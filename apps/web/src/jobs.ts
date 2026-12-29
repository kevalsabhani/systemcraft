// The engine questions that can take longer than a frame on a large design. The worker runs them, so the page stays
// live; without a worker (tests, old browsers) background.ts runs them on the page.
import type { Architecture, EngineResult, Mutation, QualConstraint } from "@systemcraft/shared";
import { cheapestResize, draftWithArchitect, highestPeak, planBudget, reviewDesign, runArchitect, runEngine, size, sizeDraft, surgeScenario, swapScenario, templateDraft, verticalVsHorizontal, type SizerOutput } from "@systemcraft/engine";
import { overloadedRun } from "./format";

export type Fix = { fix: SizerOutput | null; proven: boolean; load?: SizerOutput | null };

/** The cheapest resize that meets every limit; when there is none, the one that at least carries the load. */
function cheapestFix(arch: Architecture): Fix {
  const f = cheapestResize(arch);
  if (f.fix?.result?.verdict === "FEASIBLE") return f;
  const load = size(arch, { mode: "optimise" });
  return { ...f, load: load.architecture && load.result && !overloadedRun(load.result) && load.mutations.some((m) => m.kind !== "set_workload") ? load : null };
}

export const JOBS = {
  surge: (arch: Architecture, k: number) => surgeScenario(arch, k),
  /** how far traffic can grow before a part is overloaded or a queue cannot clear */
  holds: (arch: Architecture) => highestPeak(arch, overloadedRun),
  /** what the loss of one replica does, component by component */
  failure: (arch: Architecture): EngineResult => runEngine(arch),
  resize: (arch: Architecture, node: string) => verticalVsHorizontal(arch, node),
  swap: (arch: Architecture, m: Mutation) => swapScenario(arch, m),
  fix: (arch: Architecture) => cheapestFix(arch),
  fixPart: (arch: Architecture, node: string): Fix => ({ fix: size(arch, { mode: "node", node }), proven: false }),
  review: (arch: Architecture, observed: Parameters<typeof reviewDesign>[1]) => reviewDesign(arch, observed),
  budget: (arch: Architecture, budget: number, allowSwaps: boolean) => planBudget(arch, budget, { allowSwaps }),
  architect: (arch: Architecture, constraints: QualConstraint[], assumptions: { cacheHitRatio: boolean; completionWindow: boolean }, requirement?: string, skipRules?: string[]) => runArchitect(arch, { constraints, assumptions, requirement, skipRules }),
  draft: async (requirement: string) => { const t = templateDraft(requirement); return { t, fin: await draftWithArchitect(t, requirement) }; },
  resizeDraft: (arch: Architecture, requirement: string) => draftWithArchitect(sizeDraft(arch), requirement),
};

export type JobName = keyof typeof JOBS;
export type JobResult<K extends JobName> = Awaited<ReturnType<(typeof JOBS)[K]>>;
