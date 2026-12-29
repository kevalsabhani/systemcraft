// A worker thread for engine work. It never holds an API key and calls no one: AI calls, the spend meter, the trace store
// and the metrics are asked of the server's own thread, by message.
import { parentPort } from "node:worker_threads";
import { type AiCtx, BadRequest } from "./ai-run";
import { forwardMetrics } from "./metrics";
import type { FromWorker, ToWorker } from "./pool";
import { Stopped, TooMuchWork, Turn, inTurn, waiting } from "./turn";
import { UserKey } from "./user-key";
import { WORK } from "./work";

const port = parentPort!;
const say = (m: FromWorker) => port.postMessage(m);
const turns = new Map<number, Turn>();
const asked = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
/** the tools of an AI call in progress: they are engine work, so they run here */
const tools = new Map<number, (name: string, input: Record<string, unknown>) => Promise<unknown>>();
let ids = 0;

/** Ask the server's thread for something, and wait for it. */
const ask = <T>(job: number, what: "llm" | "available", arg: unknown, id = ++ids): Promise<T> =>
  waiting(() => new Promise<T>((ok, no) => { asked.set(id, { ok: ok as (v: unknown) => void, no }); say({ kind: "ask", job, id, what, arg }); }));

const failed = (job: number, turn: Turn, e: Error) =>
  say({ kind: "failed", job, usedMs: turn.usedMs, why: e instanceof BadRequest ? "bad" : e instanceof TooMuchWork ? "work" : e instanceof Stopped ? "stopped" : "error", message: e.message, stack: e.stack });

function contextOf(job: number, given: Extract<ToWorker, { kind: "do" }>["ctx"], turn: Turn): AiCtx {
  return {
    session: given.session, org: given.org,
    // which model, for its price; the key stays on the other side
    access: given.model ? { key: new UserKey(""), model: given.model, dailyUsd: 0 } : null,
    traces: { kind: "memory", async append(row) { say({ kind: "trace", job, row }); }, async recent() { return []; }, async byAiRun() { return []; } },
    progress: (text) => say({ kind: "progress", job, text }),
    elsewhere: {
      available: () => ask(job, "available", null),
      async llm(tok, call) {
        const id = ++ids, { tools: specs, ...rest } = call;
        tools.set(id, async (name, input) => {
          const spec = specs?.find((t) => t.name === name);
          // the turn stood still while the model was asked; the tool's own work counts
          turn.resume();
          try { return await inTurn(turn, async () => spec!.run(input)); }
          // the model must not get this as a tool's error and go on
          catch (e) { if (e instanceof TooMuchWork || e instanceof Stopped) failed(job, turn, e); throw e; }
          finally { turn.pause(); }
        });
        try {
          const r = await ask<{ tok: typeof tok; result?: unknown; error?: string }>(job, "llm", { ...rest, tools: specs?.map(({ run: _run, ...t }) => t) }, id);
          // a question can take several calls: their tokens add up
          tok.inputTokens += r.tok.inputTokens; tok.outputTokens += r.tok.outputTokens;
          if (r.error !== undefined) throw new Error(r.error);
          return r.result as never;
        } finally { tools.delete(id); }
      },
    },
  };
}

port.on("message", (m: ToWorker) => {
  if (m.kind === "ping") return say({ kind: "pong" });
  if (m.kind === "stop") { const t = turns.get(m.job); if (t) t.stopped = true; return; }
  if (m.kind === "told") { const a = asked.get(m.id); asked.delete(m.id); return m.error === undefined ? a?.ok(m.value) : a?.no(new Error(m.error)); }
  if (m.kind === "tool") {
    const run = tools.get(m.call);
    void (run ? run(m.name, m.input) : Promise.reject(new Error("this call has ended"))).then((value) => say({ kind: "tooled", id: m.id, value: JSON.stringify(value) }), (e: Error) => say({ kind: "tooled", id: m.id, error: e.message }));
    return;
  }
  const turn = new Turn(m.limitMs);
  turns.set(m.job, turn);
  const work = WORK[m.name] as (ctx: AiCtx, ...args: unknown[]) => Promise<unknown>;
  void inTurn(turn, async () => work(contextOf(m.job, m.ctx, turn), ...m.args)).then(
    // as JSON, which is what the answer becomes anyway
    (value) => say({ kind: "done", job: m.job, usedMs: turn.usedMs, value: JSON.stringify(value) }),
    (e: Error) => failed(m.job, turn, e),
  ).finally(() => turns.delete(m.job));
});
forwardMetrics((name, labels, by) => say({ kind: "count", name, labels, by }));
say({ kind: "pong" });
