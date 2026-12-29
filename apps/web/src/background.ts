// Runs an engine job in a worker, one at a time. A newer job on the same lane takes the place of one that has not
// started, so moving a slider quickly never leaves a queue of answers nobody is waiting for.
import { JOBS, type JobName, type JobResult } from "./jobs";

export type JobRequest = { kind: "job"; id: number; name: JobName; args: unknown[] };
export type JobReply = { kind: "job"; id: number; value?: unknown; error?: string };

type Waiting = JobRequest & { lane: string; done: (v: unknown) => void; fail: (e: Error) => void };

let worker: Worker | null | undefined;
let running: Waiting | null = null;
let queue: Waiting[] = [];
let ids = 0;

/** A job that a newer one on its lane replaced. The caller has asked again, so there is nothing to show. */
export class Replaced extends Error {}

function start(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === "function" ? new Worker(new URL("./confidence.worker.ts", import.meta.url), { type: "module" }) : null;
    worker?.addEventListener("message", (e: MessageEvent<JobReply>) => {
      if (e.data.kind !== "job" || e.data.id !== running?.id) return;
      const job = running;
      running = null;
      if (e.data.error !== undefined) job.fail(new Error(e.data.error)); else job.done(e.data.value);
      next();
    });
    // the worker could not load or died: finish on the page
    worker?.addEventListener("error", () => { worker = null; const job = running; running = null; if (job) queue.unshift(job); next(); });
  } catch { worker = null; }
  return worker ?? null;
}

function next() {
  if (running || !queue.length) return;
  const job = queue.shift()!;
  running = job;
  const w = start();
  if (w) { w.postMessage({ kind: "job", id: job.id, name: job.name, args: job.args } satisfies JobRequest); return; }
  // on the page: after a frame, so that "working it out" is on screen first
  setTimeout(async () => {
    try { job.done(await (JOBS[job.name] as (...a: unknown[]) => unknown)(...job.args)); } catch (e) { job.fail(e as Error); }
    running = null;
    next();
  }, 30);
}

/** Ends a lane's job, running or waiting. The running one takes its worker with it, and the next job starts a new one. */
export function stopBackground(lane: string) {
  const stopped = new Error("Stopped.");
  for (const j of queue.filter((x) => x.lane === lane)) j.fail(stopped);
  queue = queue.filter((x) => x.lane !== lane);
  if (running?.lane !== lane || !worker) return;
  const job = running;
  worker.terminate();
  worker = undefined; running = null;
  job.fail(stopped);
  next();
}

export function inBackground<K extends JobName>(lane: string, name: K, ...args: Parameters<(typeof JOBS)[K]>): Promise<JobResult<K>> {
  return new Promise((done, fail) => {
    for (const old of queue.filter((j) => j.lane === lane)) old.fail(new Replaced("replaced by a newer request"));
    queue = [...queue.filter((j) => j.lane !== lane), { kind: "job", id: ++ids, name, args, lane, done: done as (v: unknown) => void, fail }];
    next();
  });
}
