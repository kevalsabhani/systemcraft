// "How sure is this?" (docs/RELIABILITY.md §4 and §6, P0). The engine's verdict rests on one capacity figure per
// tier and one cache hit ratio; real systems land somewhere around them. This re-runs the engine on plausible
// variations of those assumptions and reports how often the verdict holds, which part breaks it, what it would cost
// to keep passing, and whether the design runs in the range where measured latency rises sharply.
// Pure and deterministic: the random draws come from a PRNG seeded with the run hash, so the same design always
// gives the same figures (in the browser and on the server).
import type { Architecture, EngineResult, PValue, Verdict } from "@systemcraft/shared";
import { getType } from "@systemcraft/knowledge";
import { runEngine } from "./engine";
import { size } from "./sizer";

/** Utilisation (%) above which a passing design is "at risk": the measured knee of a real database's latency curve
 *  (latency 9× the queueing model at 80% load, docs/RELIABILITY.md §3), and common capacity-planning practice. */
export const AT_RISK_UTILISATION = 75;

export const CONFIDENCE_DEFAULTS = {
  /** engine runs per estimate (about 50 ms for a small design) */
  trials: 200,
  /** each bounded part's capacity is scaled by a factor drawn from [1 − spread, 1 + spread] */
  spread: 0.2,
  /** each cache hit ratio moves by up to ± this much */
  hitSpread: 0.1,
  /** failing trials that also get a Sizer repair, for the cost-to-pass range (about 5 ms each) */
  repairTrials: 40,
};
export type ConfidenceOptions = Partial<typeof CONFIDENCE_DEFAULTS>;

export interface ConfidenceResult {
  runHash: string;
  trials: number;
  spread: number;
  hitSpread: number;
  verdict: Verdict;
  /** share of trials that pass every check, in % (one decimal) */
  passPct: number;
  /** share of trials with the same verdict as the design as entered, in % */
  agreementPct: number;
  /** the busiest part, when the design passes but that part runs at or above AT_RISK_UTILISATION */
  atRisk: { nodeId: string; label: string; utilisationPct: number } | null;
  /** the parts that limit the failing trials, most frequent first, as % of failing trials */
  breakers: { nodeId: string; label: string; sharePct: number }[];
  /** monthly cost to pass, over failing trials a Sizer repair can fix (null when none fail) */
  repairCost: { trials: number; p50: number; p90: number; max: number } | null;
  /** failing trials that resizing alone cannot fix (of those repaired) */
  unfixable: number;
}

/** FNV-1a: a 32-bit seed from the run hash */
function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
/** mulberry32: small, fast, deterministic */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** Draws for every trial and every varied quantity, spread evenly: each quantity's range is cut into as many equal slices
 *  as there are trials and each slice is used once, in a random order of its own (Latin hypercube sampling). The share
 *  that passes then moves far less with the seed than with independent draws. */
function evenDraws(rnd: () => number, trials: number, quantities: number): number[][] {
  return Array.from({ length: quantities }, () => {
    const slices = Array.from({ length: trials }, (_, i) => i);
    for (let i = trials - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [slices[i], slices[j]] = [slices[j], slices[i]]; }
    return slices.map((s) => (s + rnd()) / trials);
  });
}
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/** The busiest part's direct (sync) utilisation in %, or null. Queue-fed load is judged by its drain time instead. */
function busiest(r: EngineResult): { nodeId: string; label: string; utilisationPct: number } | null {
  let best: { nodeId: string; label: string; utilisationPct: number } | null = null;
  for (const n of r.nodes) {
    const u = n.utilisationSync?.value ?? (n.utilisationBuffered?.value ? null : n.utilisation?.value ?? null);
    if (u === null || u === undefined) continue;
    if (!best || u > best.utilisationPct || (u === best.utilisationPct && n.nodeId < best.nodeId)) best = { nodeId: n.nodeId, label: n.label, utilisationPct: u };
  }
  return best;
}

function limitingNode(r: EngineResult): string | null {
  const failed = r.checks.filter((c) => !c.passed && c.state !== "NOT_APPLICABLE");
  for (const id of ["capacity", "drain", "latency", "budget"]) {
    const c = failed.find((x) => x.id === id && x.limiting?.nodeId);
    if (c?.limiting?.nodeId) return c.limiting.nodeId;
  }
  return r.feasibility.bindingNodeIds[0] ?? null;
}

/** One plausible variation of the design: every bounded part's capacity and every cache hit ratio moved. */
function vary(arch: Architecture, bounded: Set<string>, rnd: () => number, spread: number, hitSpread: number): Architecture {
  const a: Architecture = JSON.parse(JSON.stringify(arch));
  for (const n of a.nodes) {
    if (bounded.has(n.id)) {
      const f = 1 - spread + 2 * spread * rnd();
      n.config.capacityScale = Math.round((n.config.capacityScale ?? 1) * f * 1e6) / 1e6;
    }
    const hit = n.config.cacheHitRatio ?? getType(n.type)?.settings.hitRatio;
    if (typeof hit === "number" && (hit > 0 || getType(n.type)?.trait === "read_absorber")) {
      const h = hit + (2 * rnd() - 1) * hitSpread;
      n.config.cacheHitRatio = Math.round(Math.min(0.99, Math.max(0, h)) * 1e4) / 1e4;
    }
  }
  return a;
}

export function confidence(arch: Architecture, opts: ConfidenceOptions = {}, base?: EngineResult): ConfidenceResult | null {
  const run = estimate(arch, opts, base);
  for (;;) { const s = run.next(); if (s.done) return s.value; }
}

/** The same estimate with a pause between its engine runs, so that a server can answer others meanwhile. */
export async function confidencePaused(arch: Architecture, pause: () => Promise<void>, opts: ConfidenceOptions = {}, base?: EngineResult): Promise<ConfidenceResult | null> {
  const run = estimate(arch, opts, base);
  for (;;) { const s = run.next(); if (s.done) return s.value; await pause(); }
}

function* estimate(arch: Architecture, opts: ConfidenceOptions, base?: EngineResult): Generator<void, ConfidenceResult | null> {
  const o = { ...CONFIDENCE_DEFAULTS, ...opts };
  // the full run: its run hash seeds the draws, so the browser and the server get the same figures
  const b = base && base.runHash ? base : runEngine(arch);
  if (b.verdict === "INVALID" || arch.nodes.length === 0) return null;
  const bounded = new Set(b.nodes.filter((n) => n.capacity?.value !== null && n.capacity?.value !== undefined).map((n) => n.nodeId));
  const label = (id: string) => b.nodes.find((n) => n.nodeId === id)?.label ?? id;
  // at most two quantities a part: its capacity and its hit ratio
  const draws = evenDraws(prng(seedOf(b.runHash)), o.trials, arch.nodes.length * 2);

  let pass = 0, agree = 0;
  const breakerCount = new Map<string, number>();
  const failing: Architecture[] = [];
  for (let i = 0; i < o.trials; i++) {
    yield;
    let q = 0;
    const a = vary(arch, bounded, () => draws[q++][i], o.spread, o.hitSpread);
    const r = runEngine(a, { skipReliability: true, skipDigest: true });
    if (r.verdict === "FEASIBLE") pass++;
    if (r.verdict === b.verdict) agree++;
    if (r.verdict === "INFEASIBLE") {
      failing.push(a);
      const id = limitingNode(r);
      if (id) breakerCount.set(id, (breakerCount.get(id) ?? 0) + 1);
    }
  }

  // cost to keep passing: a Sizer repair on an even spread of the failing trials (deterministic choice)
  const costs: number[] = [];
  let unfixable = 0;
  const step = failing.length > o.repairTrials ? failing.length / o.repairTrials : 1;
  for (let k = 0; k < failing.length && costs.length + unfixable < o.repairTrials; k += step) {
    yield;
    const s = size(failing[Math.floor(k)], { mode: "repair" });
    if (s.result && s.result.verdict === "FEASIBLE" && s.result.monthlyCost.value !== null) costs.push(s.result.monthlyCost.value);
    else unfixable++;
  }
  costs.sort((x, y) => x - y);

  const fails = failing.length;
  const top = busiest(b);
  return {
    runHash: b.runHash,
    trials: o.trials,
    spread: o.spread,
    hitSpread: o.hitSpread,
    verdict: b.verdict,
    passPct: round1((100 * pass) / o.trials),
    agreementPct: round1((100 * agree) / o.trials),
    atRisk: b.verdict === "FEASIBLE" && top && top.utilisationPct >= AT_RISK_UTILISATION ? top : null,
    breakers: [...breakerCount.entries()]
      .sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
      .slice(0, 3)
      .map(([nodeId, c]) => ({ nodeId, label: label(nodeId), sharePct: round1((100 * c) / Math.max(1, fails)) })),
    repairCost: costs.length ? { trials: costs.length, p50: round2(quantile(costs, 0.5)), p90: round2(quantile(costs, 0.9)), max: round2(costs[costs.length - 1]) } : null,
    unfixable,
  };
}

/** The estimate as figures, so the AI can cite them as tokens and Prove it can show them (they are not re-checked:
 *  they come from many engine runs, not one formula). */
export function confidenceFigures(c: ConfidenceResult, runId: string): Record<string, PValue> {
  const how = `${c.trials} engine runs, each bounded component's capacity × a factor in [${1 - c.spread}, ${1 + c.spread}] and cache hit ratios ± ${c.hitSpread}, seeded from the run hash`;
  const src = "engine: confidence estimate (docs/RELIABILITY.md)";
  const out: Record<string, PValue> = {
    "confidence.pass_pct": { id: "confidence.pass_pct", value: c.passPct, unit: "percent", formula: `share of ${how} that pass every check`, inputs: { trials: c.trials, spread: c.spread }, source: src, runId, approximate: true },
  };
  if (c.atRisk) out["confidence.at_risk_util"] = { id: "confidence.at_risk_util", value: c.atRisk.utilisationPct, unit: "percent", formula: `busiest component's direct utilisation, at or above the ${AT_RISK_UTILISATION}% at-risk line`, inputs: { threshold: AT_RISK_UTILISATION }, source: src, runId, nodeId: c.atRisk.nodeId };
  if (c.repairCost) {
    out["confidence.repair_cost.p50"] = { id: "confidence.repair_cost.p50", value: c.repairCost.p50, unit: "usd_per_month", formula: `median monthly cost after a Sizer repair, over ${c.repairCost.trials} failing runs of ${how}`, inputs: { trials: c.repairCost.trials }, source: src, runId, approximate: true };
    out["confidence.repair_cost.p90"] = { id: "confidence.repair_cost.p90", value: c.repairCost.p90, unit: "usd_per_month", formula: `90th-percentile monthly cost after a Sizer repair, over ${c.repairCost.trials} failing runs of ${how}`, inputs: { trials: c.repairCost.trials }, source: src, runId, approximate: true };
  }
  return out;
}
