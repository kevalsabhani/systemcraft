// Scenarios: a base design plus an ordered list of mutations. Surge, vertical versus horizontal, and
// component swap are built from mutations and the Sizer; the base design is never changed.
import type { Architecture, EngineResult, Mutation, ComparisonResult } from "@systemcraft/shared";
import { getType } from "@systemcraft/knowledge";
import { runEngine } from "./engine";
import { applyAll, applyMutation, clone, describeMutation, mutationId } from "./mutations";
import { size, type SizerOutput } from "./sizer";
import { compare } from "./compare";
import { cents, Decimal } from "./util";

export { clone };

export interface Scenario { id: string; label: string; mutations: Mutation[]; sizing: "none" | "repair" | "optimise" | { node: string } }

export interface ScenarioRun { architecture: Architecture; result: EngineResult; sizer: SizerOutput | null; mutations: Mutation[]; error?: string }

/** Evaluate a scenario: apply the mutations in order, size, run. */
export function evaluateScenario(base: Architecture, s: Scenario): ScenarioRun {
  const ap = applyAll(base, s.mutations);
  if (!ap.ok) return { architecture: base, result: runEngine(base), sizer: null, mutations: s.mutations, error: ap.reason };
  let arch = ap.arch;
  let sizer: SizerOutput | null = null;
  if (s.sizing !== "none") {
    sizer = typeof s.sizing === "object" ? size(arch, { mode: "node", node: s.sizing.node }) : size(arch, { mode: s.sizing });
    // sized for the load alone, a design can still miss its budget or latency limit while another size meets them all
    if (s.sizing === "repair" && sizer.result?.verdict !== "FEASIBLE") sizer = cheapestResize(arch).fix ?? sizer;
    if (sizer.architecture) arch = sizer.architecture;
  }
  return { architecture: arch, result: runEngine(arch), sizer, mutations: [...s.mutations, ...(sizer?.mutations ?? [])] };
}

/** The design with the peak multiplier set (the surge mutation). */
export function surge(arch: Architecture, k: number): Architecture {
  const r = applyMutation(arch, { kind: "set_workload", key: "peakMultiplier", value: k });
  return r.ok ? r.arch : clone(arch);
}

/** The peak that is `times` today's, as a multiple of normal traffic: "a surge" with no figure means three times today's. */
export const grownPeak = (arch: Architecture, times = 3): number => times * Math.max(1, arch.workload.peakMultiplier ?? 1);

/** How far the traffic can grow, as a multiple of normal traffic to the hundredth: the last level at which `fails` is
 *  false, and the first of the levels tried at which it is true. Nothing holds when even normal traffic fails. */
export function highestPeak(arch: Architecture, fails: (r: EngineResult) => boolean, levels = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10]): { holds: number | null; first: { level: number; result: EngineResult } | null } {
  const run = (k: number) => runEngine(surge(arch, k), { skipReliability: true, skipDigest: true });
  let lo: number | null = null, first: { level: number; result: EngineResult } | null = null;
  for (const level of levels) { const result = run(level); if (fails(result)) { first = { level, result }; break; } lo = level; }
  if (lo === null || !first) return { holds: lo, first };
  let a = Math.round(lo * 100), b = Math.round(first.level * 100);
  while (b - a > 1) { const mid = Math.floor((a + b) / 2), result = run(mid / 100); if (fails(result)) { b = mid; first = { level: mid / 100, result }; } else a = mid; }
  return { holds: a / 100, first };
}

export interface SurgeResult {
  k: number;
  base: EngineResult;
  unscaled: EngineResult;
  scaled: ScenarioRun;
  newlyBottlenecked: string[];
  /** the resized design carries the load and clears its backlog */
  survives: boolean;
  /** the resized design passes every check, the budget and latency limits included */
  passes: boolean;
  costToSurvive: { duringPeak: number | null; always: number | null };
  cmp: ComparisonResult;
}

/** The node passes F-CHECK-01 and F-CHECK-02 in this run. */
export function nodePasses(r: EngineResult, id: string, windowMin: number): boolean {
  const n = r.nodes.find((x) => x.nodeId === id);
  if (!n) return true;
  const t = r.figures["input.target_utilisation"]?.value ?? 95;
  const capOk = !n.utilisationSync || (n.utilisationSync.value ?? 0) <= t;
  const drainOk = !n.drainMinutes || (n.drainMinutes.state !== "NEVER_DRAINS" && (n.drainMinutes.value ?? 0) <= windowMin);
  return capOk && drainOk;
}

/** Traffic surge: base, unscaled surge and scaled surge (repair sizing). Cost to survive under both billing modes. */
export function surgeScenario(arch: Architecture, k: number): SurgeResult {
  const base = runEngine(arch);
  const unscaled = runEngine(surge(arch, k));
  const scaled = evaluateScenario(arch, { id: `surge_${k}x`, label: `${k}× surge`, mutations: [{ kind: "set_workload", key: "peakMultiplier", value: k }], sizing: "repair" });
  const win = arch.workload.completionWindowMin ?? 60;
  const newlyBottlenecked = base.nodes.filter((n) => nodePasses(base, n.nodeId, win) && !nodePasses(unscaled, n.nodeId, win)).map((n) => n.nodeId);
  const s = scaled.result;
  const survives = s.feasibility.utilisationOk && s.feasibility.drainOk;
  const diff = (x: number | null, y: number | null) => (x === null || y === null ? null : cents(new Decimal(y).minus(x)));
  return {
    k, base, unscaled, scaled, newlyBottlenecked, survives, passes: s.verdict === "FEASIBLE",
    costToSurvive: { duringPeak: diff(base.costDuringPeak.value, s.costDuringPeak.value), always: diff(base.costAlways.value, s.costAlways.value) },
    cmp: compare(base, s),
  };
}

/** Cost to survive a k× surge (during_peak billing). */
export function costToSurvive(arch: Architecture, k: number) {
  const r = surgeScenario(arch, k);
  return { arch: r.scaled.architecture, base: r.base, scaled: r.scaled.result, delta: r.costToSurvive.duringPeak, deltaAlways: r.costToSurvive.always };
}

const WRITES_ON_ONE = "More replicas don't help: every write goes to one of them, and that one is full.";

export interface ScaleOption {
  kind: "vertical" | "horizontal" | "cheapest";
  run: ScenarioRun;
  feasible: boolean;
  tier: string;
  replicas: number;
  nodeCost: number | null;
  nodeCostDelta: number | null;
  limit: string | null;
}

/** Vertical versus horizontal scaling for one node: three options through the Sizer, each run through the engine. */
export function verticalVsHorizontal(arch: Architecture, nodeId: string): { today: EngineResult; options: ScaleOption[] } {
  const today = runEngine(arch);
  const n = arch.nodes.find((x) => x.id === nodeId);
  const t = n ? getType(n.type) : undefined;
  const todayCost = today.nodes.find((x) => x.nodeId === nodeId)?.monthlyCost.value ?? null;
  const options: ScaleOption[] = [];
  for (const kind of ["vertical", "horizontal", "cheapest"] as const) {
    const sz = size(arch, { mode: kind === "cheapest" ? "node" : kind, node: nodeId });
    const runArch = sz.architecture ?? arch;
    const res = sz.result ?? runEngine(runArch);
    const nr = res.nodes.find((x) => x.nodeId === nodeId);
    const feasible = sz.claim !== "proven_infeasible" && !!sz.architecture;
    let limit: string | null = null;
    if (!feasible && t && n) {
      if (kind === "vertical") limit = "Largest tier reached";
      else if (kind === "horizontal") limit = t.replica && (nr?.bindingNote ?? today.nodes.find((x) => x.nodeId === nodeId)?.bindingNote) ? WRITES_ON_ONE : "Maximum replicas reached";
      else limit = t.replica ? WRITES_ON_ONE : "No size is enough";
    } else if (feasible && t && nr) {
      if (kind === "vertical" && nr.tierId === t.tiers[t.tiers.length - 1]) limit = "Largest tier reached";
      if (kind === "horizontal" && nr.replicas === t.maxReplicas) limit = "Maximum replicas reached";
    }
    options.push({
      kind, run: { architecture: runArch, result: res, sizer: sz, mutations: sz.mutations }, feasible,
      tier: nr?.tierId ?? n?.tier.instanceSize ?? "", replicas: nr?.replicas ?? n?.tier.replicas ?? 1,
      nodeCost: feasible ? nr?.monthlyCost.value ?? null : null,
      nodeCostDelta: feasible && todayCost !== null && nr?.monthlyCost.value != null ? cents(new Decimal(nr.monthlyCost.value).minus(todayCost)) : null,
      limit,
    });
  }
  return { today, options };
}

/** Component swap or "sync call to async queued write": one structural mutation, then the Sizer in node mode on one node. */
export function swapScenario(arch: Architecture, m: Mutation): { base: EngineResult; run: ScenarioRun; cmp: ComparisonResult; label: string; /** the parts as they are now, resized, when they do not pass as they stand */ kept: EngineResult | null; /** other parts were resized too: the ones that no longer coped */ others: boolean; /** when the design with the change misses its budget or latency limit: every part at its cheapest size that meets them all */ fitted: ScenarioRun | null } {
  const base = runEngine(arch);
  let node: string | undefined;
  if (m.kind === "swap_type") node = m.node;
  if (m.kind === "insert_queue") node = m.edge.split("~")[1];
  const one = evaluateScenario(arch, { id: mutationId(m), label: describeMutation(m, arch), mutations: [m], sizing: node ? { node } : "none" });
  // Sizing the changed part is enough when the rest copes; otherwise each part that fails is resized as well, and only
  // those: parts that cope keep their size, so that the difference is what the change costs.
  let run = one, fitted: ScenarioRun | null = null;
  if (!one.error && one.result.verdict === "INFEASIBLE") {
    const more = size(one.architecture, { mode: "repair" });
    if (more.architecture && more.result && more.mutations.length && (more.result.verdict === "FEASIBLE" || more.result.feasibility.utilisationOk))
      run = { architecture: more.architecture, result: runEngine(more.architecture), sizer: more, mutations: [...one.mutations, ...more.mutations] };
    const all = run.result.verdict === "INFEASIBLE" ? cheapestResize(run.architecture).fix : null;
    if (all?.architecture && all.result) fitted = { architecture: all.architecture, result: runEngine(all.architecture), sizer: all, mutations: [...run.mutations, ...all.mutations] };
  }
  const kept = base.verdict === "INFEASIBLE" ? cheapestResize(arch).fix?.result ?? null : null;
  return { base, run, cmp: compare(base, run.result), label: m.kind === "insert_queue" ? "Direct call to queued write" : describeMutation(m, arch), kept, others: run !== one, fitted };
}

/** Swap a node's type (no sizing). */
export function swapComponent(arch: Architecture, nodeId: string, toType: string): Architecture {
  const r = applyMutation(arch, { kind: "swap_type", node: nodeId, toType });
  return r.ok ? r.arch : clone(arch);
}

/** The cheapest resize that makes a failing design pass: first keep every part that copes and resize only what fails
 *  ("repair"); a budget or latency failure has no overloaded part to repair, so then every part may be resized.
 *  `proven` is true only when the Sizer proved that no size of this layout passes. */
export function cheapestResize(arch: Architecture): { fix: SizerOutput | null; proven: boolean } {
  const passes = (z: SizerOutput) => z.result?.verdict === "FEASIBLE";
  const repair = size(arch, { mode: "repair", enforceBudget: true, enforceLatency: true });
  if (passes(repair)) return { fix: repair, proven: false };
  const all = size(arch, { mode: "optimise", enforceBudget: true, enforceLatency: true });
  return passes(all) ? { fix: all, proven: false } : { fix: null, proven: all.claim === "proven_infeasible" };
}
