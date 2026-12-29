// Engine work that is too slow for the main thread, so editing the canvas never stutters:
//  - "resilience": the reliability pass (lose one replica and re-run each part, about nine tenths of a run's time on
//    a large design). The main thread shows a fast run without it at once; only the pass's verdict comes back, so
//    the screen does not re-render for it.
//  - "confidence": the confidence estimate (a few hundred engine runs plus some Sizer repairs).
//  - "job": a question asked on screen that may take longer than a frame (see jobs.ts and background.ts).
// The engine is pure, so a worker gives the same figures as the server. The store runs one worker per kind, so a
// slow confidence job never holds back a full run.
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { confidence, runEngine, type ConfidenceResult } from "@systemcraft/engine";
import type { JobReply, JobRequest } from "./background";
import { JOBS } from "./jobs";

export type WorkerRequest = { kind: "confidence" | "resilience"; key: string; arch: Architecture };
export type Resilience = Pick<EngineResult["reliability"], "resilient" | "resilienceNotes">;
export type WorkerReply =
  | { kind: "confidence"; key: string; value: ConfidenceResult | null; error?: string }
  | { kind: "resilience"; key: string; value: Resilience | null; error?: string };

const post = (m: WorkerReply | JobReply) => (self as unknown as { postMessage: (m: WorkerReply | JobReply) => void }).postMessage(m);

self.addEventListener("message", (e: MessageEvent<WorkerRequest | JobRequest>) => {
  if (e.data.kind === "job") {
    const { id, name, args } = e.data;
    void (async () => {
      try { post({ kind: "job", id, value: await (JOBS[name] as (...a: unknown[]) => unknown)(...args) }); }
      catch (err) { post({ kind: "job", id, error: (err as Error).message }); }
    })();
    return;
  }
  const { kind, key, arch } = e.data;
  try {
    if (kind === "resilience") {
      const r = runEngine(arch, { skipDigest: true }).reliability;
      post({ kind, key, value: { resilient: r.resilient, resilienceNotes: r.resilienceNotes } });
    } else post({ kind, key, value: confidence(arch) });
  } catch (err) {
    post({ kind, key, value: null, error: (err as Error).message } as WorkerReply);
  }
});
