// Designing to a fixed budget: what the money buys. The Architect finds the cheapest design at three levels of safety,
// from one copy of everything to room for growth. The strongest level that fits is recommended; when none fits, the
// answer is how much traffic the budget does carry and what could be given up, each with its price from the engine.
import type { Architecture, EngineResult, QualConstraint } from "@systemcraft/shared";
import { getType, PRODUCTION_TYPES, REVIEW } from "@systemcraft/knowledge";
import { runArchitect } from "./architect";
import { runEngine } from "./engine";
import { clone } from "./mutations";
import { size } from "./sizer";
import { cents, Decimal, store, sum } from "./util";

export type LevelId = "lean" | "safe" | "roomy";
export interface BudgetLevel {
  id: LevelId; name: string; meaning: string;
  architecture: Architecture | null;
  result: EngineResult | null;
  /** USD a month; null when no design at this level passes the checks at any price */
  cost: number | null;
  /** the same with one-year commitments on the parts that always run; null when that changes nothing */
  committedCost: number | null;
  fits: "yes" | "committed" | "no";
  /** expected minutes a month the system is down, from the availability estimate */
  downMinutes: number | null;
  /** what the Architect changed besides sizes */
  changes: string[];
  /** why nothing passes, when cost is null */
  problem: string | null;
}
export interface GiveUp { id: string; text: string; saving: number; cost: number; fits: boolean }
export interface BudgetPlan {
  budget: number;
  levels: BudgetLevel[];
  recommended: LevelId | null;
  /** the most traffic the recommended level carries within the budget; for the lean level when none fits */
  capacity: { level: LevelId; times: number; rps: number; limitedBy: "budget" | "size" } | null;
  /** the least the recommended (or cheapest) design costs, with almost no traffic: its always-on parts */
  floorCost: number | null;
  /** ways down from the cheapest level above the budget, largest saving first */
  giveUps: GiveUp[];
  notes: string[];
}
export interface BudgetOptions { constraints?: QualConstraint[]; /** let the Architect replace parts by another type or remove them */ allowSwaps?: boolean }

const LEVELS: Record<LevelId, [string, string]> = {
  lean: ["Lean", "The cheapest that carries the load. Components without a spare replica stop the system when they fail."],
  safe: ["Safe", "Keeps working when any one instance or zone is lost."],
  roomy: ["Room to grow", "Safe, and sized for 50% more traffic than today."],
};
const GROWTH = 1.5, MONTH_MIN = 43_800;

/** Every part with a single copy, or with the spare ones that keep it running. */
function protect(a: Architecture, spare: boolean): Architecture {
  const out = clone(a);
  out.constraints = { ...out.constraints, budgetMonthlyUSD: null, requireN1: spare };
  for (const n of out.nodes) {
    const t = getType(n.type);
    if (!t) continue;
    if (out.profile === "production" ? PRODUCTION_TYPES[t.id]?.standby !== undefined : out.profile === "advanced" && t.stateful && t.capacity === "chart_tier") n.config = { ...n.config, multiAZ: spare };
  }
  return out;
}
const withTraffic = (a: Architecture, times: number): Architecture => ({ ...a, workload: { ...a.workload, rps: a.workload.rps * times } });

/** One-year commitments on what runs all month; null in a profile without them, or when nothing qualifies. */
function commit(a: Architecture): Architecture | null {
  if (a.profile !== "production" && a.profile !== "advanced") return null;
  const out = clone(a), steady = (a.workload.peakMultiplier ?? 1) === 1 || a.workload.peakProvisioning === "always";
  let any = false;
  for (const n of out.nodes) {
    const t = getType(n.type)!;
    if ((n.commitment ?? "on_demand") !== "on_demand" || !t.pricing.some((r) => r.driver === "replica_months" || r.driver === "primary_months") || (t.scalesOnDemand && !steady)) continue;
    n.commitment = "ri_1y"; any = true;
  }
  return any ? out : null;
}

const costOf = (a: Architecture | null) => { if (!a) return null; const r = runEngine(a, { skipReliability: true }); return r.verdict === "INVALID" ? null : r.monthlyCost.value; };

export async function planBudget(arch: Architecture, budget: number, o: BudgetOptions = {}): Promise<BudgetPlan> {
  const keep: QualConstraint[] = o.allowSwaps ? [] : arch.nodes.map((n) => ({ kind: "keep_component" as const, node: n.id }));
  const constraints = [...(o.constraints ?? []), ...keep];
  const notes: string[] = [];
  const cheapest = (a: Architecture, cs = constraints) => runArchitect(a, { constraints: cs, maxRounds: 3, maxCandidates: 40 });

  const levels: BudgetLevel[] = [];
  for (const id of ["lean", "safe", "roomy"] as LevelId[]) {
    const base = protect(arch, id !== "lean");
    const found = await cheapest(id === "roomy" ? withTraffic(base, GROWTH) : base);
    const ok = found.verdict === "FEASIBLE" && found.best !== null;
    // the sizes are for the larger traffic, the bill is for today's
    const design = ok ? { ...found.best!, workload: arch.workload, constraints: { ...arch.constraints, budgetMonthlyUSD: budget, requireN1: id !== "lean" } } : null;
    const result = design && runEngine(design), committed = design && commit(design);
    const cost = result?.monthlyCost.value ?? null, committedCost = costOf(committed);
    const cheaper = committedCost !== null && cost !== null && committedCost < cost ? committedCost : null;
    levels.push({
      id, name: LEVELS[id][0], meaning: LEVELS[id][1], architecture: design, result, cost, committedCost: cheaper,
      fits: cost === null ? "no" : cost <= budget ? "yes" : cheaper !== null && cheaper <= budget ? "committed" : "no",
      downMinutes: result ? store((1 - result.reliability.availability.value!) * MONTH_MIN, 1) : null, changes: ok ? found.changes : [], problem: ok ? null : found.explanation,
    });
  }
  const best = (f: BudgetLevel["fits"]) => [...levels].reverse().find((l) => l.fits === f);
  const pick = best("yes") ?? best("committed") ?? null;
  const committing = pick?.fits === "committed";
  if (committing) { pick!.architecture = commit(pick!.architecture!); pick!.result = runEngine(pick!.architecture!); }

  // how far the money goes: the same parts, resized for more or less traffic, until the budget is spent
  const from = pick ?? levels.find((l) => l.architecture) ?? null;
  let capacity: BudgetPlan["capacity"] = null, floorCost: number | null = null;
  if (from?.architecture) {
    floorCost = size(withTraffic({ ...from.architecture, constraints: { ...from.architecture.constraints, budgetMonthlyUSD: null } }, 0.001), { mode: "optimise" }).cost;
    const tryAt = (times: number): "ok" | "budget" | "size" => {
      const s = size(withTraffic({ ...from.architecture!, constraints: { ...from.architecture!.constraints, budgetMonthlyUSD: null } }, times), { mode: "optimise", enforceLatency: true });
      if (!s.architecture || s.result?.verdict !== "FEASIBLE") return "size";
      return s.cost! <= budget ? "ok" : "budget";
    };
    let lo = pick ? 1 : 0, hi = pick ? 2 : 1, why: "budget" | "size" = "budget";
    if (pick) for (let t = tryAt(hi); hi < 1024; t = tryAt(hi)) { if (t !== "ok") { why = t; break; } lo = hi; hi *= 2; }
    for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2, t = tryAt(mid); if (t === "ok") lo = mid; else { hi = mid; why = t; } }
    if (lo > 0) { const times = Math.floor(lo * 100) / 100; if (times > 0) capacity = { level: from.id, times, rps: Math.floor(arch.workload.rps * times), limitedBy: why }; }
  }

  // what to give up: from the cheapest level that does not fit on list prices
  const target = levels.find((l) => l.fits !== "yes" && l.architecture);
  const giveUps: GiveUp[] = [];
  if (target?.architecture && target.cost !== null) {
    const base = target.architecture, list = target.cost;
    const offer = (id: string, text: string, cost: number | null | undefined) => { if (cost != null && list - cost >= REVIEW.minSaving.usd) giveUps.push({ id, text, saving: store(list - cost), cost: store(cost), fits: cost <= budget }); };
    const uncommitted = clone(base); for (const n of uncommitted.nodes) if (n.commitment === "ri_1y") delete n.commitment;
    offer("commit", "Commit for one year to the components that always run. You pay even if you stop using them.", target.committedCost);
    if (base.profile === "production") {
      const spot = clone(uncommitted); let any = false;
      for (const n of spot.nodes) if (getType(n.type)!.scalesOnDemand) { n.commitment = "spot"; any = true; }
      if (any) offer("spot", "Run containers on Spot capacity. AWS can stop them with two minutes' notice, so keep some on normal capacity.", costOf(spot));
      const r = runEngine(uncommitted, { skipReliability: true });
      const line = (f: (l: EngineResult["costLines"][number]) => boolean) => sum(r.costLines.filter(f).map((l) => l.cost.value!));
      offer("logs", "Write half as many logs, or use the cheaper log class for those no alarm reads.", cents(new Decimal(list).minus(new Decimal(line((l) => l.priceId === "logs.ingest")).mul(REVIEW.cheaperLogs))));
      offer("arm", "Move containers to ARM processors. The images must be built for ARM.", cents(new Decimal(list).minus(r.nodes.reduce((s, n) => {
        const node = uncommitted.nodes.find((x) => x.id === n.nodeId)!, f = PRODUCTION_TYPES[getType(node.type)!.id]?.armFactor;
        return f ? s.plus(new Decimal(1).minus(f).mul(line((l) => l.nodeId === n.nodeId && l.priceId === n.tierId))) : s;
      }, new Decimal(0)))));
    }
    const again = async (a: Architecture, cs = constraints) => { const f = await cheapest({ ...a, constraints: { ...a.constraints, budgetMonthlyUSD: null } }, cs); return f.verdict === "FEASIBLE" ? f.bestResult!.monthlyCost.value : null; };
    const start = protect(target.id === "roomy" ? withTraffic(arch, GROWTH) : arch, target.id !== "lean");
    if (arch.constraints.maxLatencyMs !== null) offer("latency", `Drop the ${arch.constraints.maxLatencyMs} ms latency limit.`, await again({ ...start, constraints: { ...start.constraints, maxLatencyMs: null } }));
    if (!o.allowSwaps) offer("swaps", "Let the design change component types, for example to another kind of database. The application has to change with it.", await again(start, o.constraints ?? []));
    giveUps.sort((x, y) => y.saving - x.saving);
  }
  if ((arch.profile ?? "standard") !== "production") notes.push("Costs use the price chart alone. Switch the design to the production profile to include the AWS charges it leaves out, such as logs and standby replicas.");
  if (committing) notes.push("The recommended level fits only with one-year commitments, which its design here includes.");
  return { budget, levels, recommended: pick?.id ?? null, capacity, floorCost, giveUps, notes };
}
