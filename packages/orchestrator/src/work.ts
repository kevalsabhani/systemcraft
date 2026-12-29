// The work that can take seconds of processor time, by name. It runs in a worker thread (pool.ts, worker.ts), or on the
// server's own thread in tests; the code is the same.
import { finishPausing, runEngineWork, runStepsWork } from "@systemcraft/engine";
import type { Architecture, ScenarioRequest } from "@systemcraft/shared";
import { advisor, architect, decisionReport, draft, suggestConstraints } from "./ai";
import { type AiCtx, BadRequest } from "./ai-run";
import { gateExample } from "./gate-example";
import { checkGate, MAX_PROSE_CHARS, renderTokens } from "./grounding";
import { breathe } from "./turn";

export const WORK = {
  advisor, architect, draft, report: decisionReport, constraints: suggestConstraints,
  engine: async (_ctx: AiCtx, arch: Architecture) => finishPausing(runEngineWork(arch), breathe),
  /** always against Sample 1's figures: its handles are the ones the page lists */
  async grounding(_ctx: AiCtx, prose: string) {
    const { gate, arch } = gateExample(), r = checkGate(prose, gate, arch);
    return { ...r, rendered: r.rendered ?? undefined, preview: r.ok ? undefined : renderTokens(prose.slice(0, MAX_PROSE_CHARS), gate) };
  },
  async scenario(_ctx: AiCtx, arch: Architecture, scenario: ScenarioRequest) {
    const r = await finishPausing(runStepsWork(arch, scenario.steps, scenario.sizing), breathe);
    if (r.error) throw new BadRequest(r.error);
    return { architecture: r.arch, mutations: r.mutations, sizerClaim: r.claim, result: await finishPausing(runEngineWork(r.arch), breathe) };
  },
};
export type WorkName = keyof typeof WORK;
export type WorkArgs<N extends WorkName> = Parameters<(typeof WORK)[N]> extends [AiCtx, ...infer A] ? A : never;
export type WorkResult<N extends WorkName> = Awaited<ReturnType<(typeof WORK)[N]>>;
