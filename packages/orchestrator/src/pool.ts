// Runs engine work in worker threads, so that a hard question does not hold up everyone else, and ends work that takes
// too much processor time or that nobody waits for any more. Several jobs share a thread, as most of an AI request's time
// is spent waiting for the model. Without threads (tests), the same work runs here, under the same limits.
import { Worker } from "node:worker_threads";
import { type AiCtx, BadRequest, llm, llmAvailable } from "./ai-run";
import { describeLlmError, type StructuredCall, type ToolSpec } from "./llm";
import { type Metric, count } from "./metrics";
import type { Model } from "./models";
import type { TraceRow } from "./traces";
import { Stopped, TooMuchWork, Turn, inTurn } from "./turn";
import { WORK, type WorkArgs, type WorkName, type WorkResult } from "./work";

type LlmCall = Omit<StructuredCall, "access" | "signal" | "beforeRound">;
export type ToWorker =
  | { kind: "ping" }
  | { kind: "do"; job: number; name: WorkName; args: unknown[]; limitMs: number; ctx: { session: string; org?: string; model?: Model } }
  | { kind: "stop"; job: number }
  | { kind: "told"; id: number; value?: unknown; error?: string }
  | { kind: "tool"; id: number; call: number; name: string; input: Record<string, unknown> };
export type FromWorker =
  | { kind: "pong" }
  | { kind: "ask"; job: number; id: number; what: "llm" | "available"; arg: unknown }
  | { kind: "tooled"; id: number; value?: string; error?: string }
  | { kind: "trace"; job: number; row: Omit<TraceRow, "id" | "at"> }
  | { kind: "progress"; job: number; text: string }
  | { kind: "count"; name: Metric; labels: Record<string, string>; by: number }
  | { kind: "done"; job: number; usedMs: number; value: string }
  | { kind: "failed"; job: number; usedMs: number; why: "bad" | "work" | "stopped" | "error"; message: string; stack?: string };

interface Job { ctx: AiCtx; done: (value: unknown, usedMs: number) => void; fail: (e: Error, usedMs: number) => void; writes: Promise<unknown>[] }
interface Thread { worker: Worker; jobs: Map<number, Job>; heardAt: number }

export interface PoolOptions {
  /** 0 = on this thread */
  threads: number;
  /** processor time one piece of work may use */
  limitMs: number;
  /** a thread that says nothing for this long is stuck: it is ended, with everything on it */
  silentMs?: number;
  log?: (m: string) => void;
}

export class Pool {
  private threads: (Thread | null)[];
  private tools = new Map<number, { job: number; ok: (v: unknown) => void; no: (e: Error) => void }>();
  private watch: NodeJS.Timeout | null = null;
  private ids = 0;
  constructor(private o: PoolOptions) {
    this.threads = Array.from({ length: o.threads }, () => null);
    const silent = o.silentMs ?? 20_000;
    if (o.threads) this.watch = setInterval(() => {
      for (const [i, t] of this.threads.entries()) if (t) {
        if (performance.now() - t.heardAt > silent && t.jobs.size) this.end(i, new TooMuchWork());
        else t.worker.postMessage({ kind: "ping" } satisfies ToWorker);
      }
    }, silent / 4).unref();
  }

  /** `onUsed` hears how much processor time the work took, however it ended. Rejects with BadRequest, TooMuchWork,
   *  Stopped, or the error of the work. */
  run<N extends WorkName>(name: N, ctx: AiCtx, args: WorkArgs<N>, onUsed: (ms: number) => void = () => {}): Promise<WorkResult<N>> {
    if (ctx.stopped?.aborted) return Promise.reject(new Stopped());
    return this.threads.length ? this.there(name, ctx, args, onUsed) : this.here(name, ctx, args, onUsed);
  }

  private async here<N extends WorkName>(name: N, ctx: AiCtx, args: WorkArgs<N>, onUsed: (ms: number) => void): Promise<WorkResult<N>> {
    const turn = new Turn(this.o.limitMs), stop = () => { turn.stopped = true; };
    ctx.stopped?.addEventListener("abort", stop);
    try { return await inTurn(turn, async () => (WORK[name] as (c: AiCtx, ...a: unknown[]) => Promise<unknown>)(ctx, ...args)) as WorkResult<N>; }
    finally { ctx.stopped?.removeEventListener("abort", stop); onUsed(turn.usedMs); }
  }

  private there<N extends WorkName>(name: N, ctx: AiCtx, args: WorkArgs<N>, onUsed: (ms: number) => void): Promise<WorkResult<N>> {
    // the thread with the least to do
    let at = 0;
    for (let i = 1; i < this.threads.length; i++) if ((this.threads[i]?.jobs.size ?? 0) < (this.threads[at]?.jobs.size ?? 0)) at = i;
    const t = (this.threads[at] ??= this.start(at)), id = ++this.ids;
    return new Promise<WorkResult<N>>((ok, no) => {
      const stop = () => t.worker.postMessage({ kind: "stop", job: id } satisfies ToWorker);
      // work that has ended needs no more answers from the model
      const ended = new AbortController();
      ctx.signal = AbortSignal.any([ended.signal, ...(ctx.signal ? [ctx.signal] : [])]);
      const over = (usedMs: number) => {
        t.jobs.delete(id); ctx.stopped?.removeEventListener("abort", stop); ended.abort();
        for (const [k, w] of this.tools) if (w.job === id) { this.tools.delete(k); w.no(new Stopped()); }
        onUsed(usedMs);
      };
      const writes: Promise<unknown>[] = [];
      // the steps of a run can be opened as soon as its answer is there, so they are stored first
      t.jobs.set(id, { ctx, writes, done: (v, ms) => { over(ms); void Promise.allSettled(writes).then(() => ok(v as WorkResult<N>)); }, fail: (e, ms) => { over(ms); no(e); } });
      ctx.stopped?.addEventListener("abort", stop);
      t.worker.postMessage({ kind: "do", job: id, name, args, limitMs: this.o.limitMs, ctx: { session: ctx.session, org: ctx.org, model: ctx.access?.model } } satisfies ToWorker);
    });
  }

  private start(at: number): Thread {
    // built, it is a file beside the server's; from source it is loaded the way the server was
    const source = import.meta.url.endsWith(".ts");
    const worker = new Worker(new URL(source ? "./worker.ts" : "./worker.js", import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 512 }, ...(source ? { execArgv: ["--import", "tsx"] } : {}) });
    const t: Thread = { worker, jobs: new Map(), heardAt: performance.now() };
    worker.on("message", (m: FromWorker) => this.hear(t, m));
    worker.on("error", (e: Error) => { if (this.threads[at] === t) { this.o.log?.(`a worker thread stopped: ${e.message}`); this.end(at, new Error("the calculation stopped unexpectedly")); } });
    worker.on("exit", () => { if (this.threads[at] === t) this.end(at, new Error("the calculation stopped unexpectedly")); });
    worker.unref();
    return t;
  }

  /** Ends a thread and everything on it. The next piece of work starts a new one. */
  private end(at: number, why: Error): void {
    const t = this.threads[at];
    if (!t) return;
    this.threads[at] = null;
    void t.worker.terminate();
    const spent = performance.now() - t.heardAt;
    for (const j of [...t.jobs.values()]) j.fail(why, spent);
  }

  private hear(t: Thread, m: FromWorker): void {
    t.heardAt = performance.now();
    if (m.kind === "pong") return;
    if (m.kind === "count") return count(m.name, m.labels, m.by);
    if (m.kind === "tooled") { const w = this.tools.get(m.id); this.tools.delete(m.id); return m.error === undefined ? w?.ok(m.value === undefined ? undefined : JSON.parse(m.value)) : w?.no(new Error(m.error)); }
    const j = t.jobs.get(m.job);
    if (!j) return;
    if (m.kind === "progress") return j.ctx.progress?.(m.text);
    if (m.kind === "trace") {
      // the thread cannot know the key, so it is taken out here
      const hide = j.ctx.access?.key.hide.bind(j.ctx.access.key), row = hide ? JSON.parse(hide(JSON.stringify(m.row))) as typeof m.row : m.row;
      j.writes.push(j.ctx.traces.append(row));
      return;
    }
    if (m.kind === "done") return j.done(JSON.parse(m.value), m.usedMs);
    if (m.kind === "failed") {
      const e = m.why === "bad" ? new BadRequest(m.message) : m.why === "work" ? new TooMuchWork() : m.why === "stopped" ? new Stopped() : Object.assign(new Error(m.message), { stack: m.stack });
      return j.fail(e, m.usedMs);
    }
    const tell = (value: unknown) => t.worker.postMessage({ kind: "told", id: m.id, value } satisfies ToWorker);
    const broke = (e: Error) => t.worker.postMessage({ kind: "told", id: m.id, error: e.message } satisfies ToWorker);
    if (m.what === "available") return void llmAvailable(j.ctx).then(tell, broke);
    const { tools, ...call } = m.arg as LlmCall & { tools?: Omit<ToolSpec, "run">[] }, tok = { inputTokens: 0, outputTokens: 0 };
    const withTools = tools?.map((s): ToolSpec => ({ ...s, run: (input) => new Promise((ok, no) => {
      const id = ++this.ids;
      this.tools.set(id, { job: m.job, ok, no });
      t.worker.postMessage({ kind: "tool", id, call: m.id, name: s.name, input } satisfies ToWorker);
    }) }));
    void llm(j.ctx, tok, { ...call, tools: withTools }).then((result) => tell({ tok, result: JSON.parse(JSON.stringify(result)) }), (e) => tell({ tok, error: describeLlmError(e) })).catch(broke);
  }

  async close(): Promise<void> {
    if (this.watch) clearInterval(this.watch);
    const all = this.threads.map((t, i) => { this.end(i, new Stopped()); return t?.worker.terminate(); });
    await Promise.all(all);
  }
}
