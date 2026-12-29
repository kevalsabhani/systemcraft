// The Sizer: a tier and a replica count for each node of a fixed topology.
// Each node's loads do not depend on any node's size, so nodes are sized one at a time with the engine's own
// per-node functions; only the latency limit ties nodes together, through the worst path.
import type { Architecture, Mutation, SizerMode, SizerResult, EngineResult } from "@systemcraft/shared";
import { getPrice, getType, priceFor } from "@systemcraft/knowledge";
import { prepare, tierName, type NNode } from "./model";
import { analyse, peakLoads, propagate, worstPath, runEngine } from "./engine";
import { caps, burst, passesNode, baseLatency, latencyOf, nodeCost, modeCost, systemCosts, hasStandby, pathPercentile, EXPONENTIAL, networkUse, maxConnections, type Loads } from "./formulas";
import { applyAll } from "./mutations";
import { cmpStr, cents, Decimal, finish, store, type Work } from "./util";

export interface SizeOptions {
  /** databases whose primary must answer every read, because a read copy can be a moment behind */
  primaryOnly?: string[];
  mode: SizerMode;
  /** the node for vertical, horizontal and node modes */
  node?: string;
  enforceBudget?: boolean;
  enforceLatency?: boolean;
  /** test knob (a very small catalogue): consider only the first maxTiers tiers and up to maxReplicas replicas */
  micro?: { maxTiers: number; maxReplicas: number };
  /** the response-time limit must also hold between peaks, with the fewer copies that the bill then counts */
  betweenPeaks?: boolean;
  /** production: connections each database must accept, set by size() itself when a first answer opens too many */
  minConnections?: Record<string, number>;
  /** the sizes each part can take, kept while the same design is sized again for another response-time limit */
  known?: Map<string, Option[]>;
}

interface Option { tier: string; tierIdx: number; replicas: number; cost: number; latency: number; quiet: number; feasible: boolean }

export interface SizerOutput extends SizerResult {
  result: EngineResult | null;
  /** the shortest worst path (or percentile of it, if the limit is one) that any capacity-feasible sizing gives, when none meets the limit */
  fastestMs?: number;
}

/**
 * Sizes the design. In production a database also has to accept the connections its callers open, which depends on
 * how many replicas the callers get: when an answer opens too many, the database is sized again for that number.
 *
 * The answer always carries the load. It keeps to the budget and the response-time limit only when `enforceBudget` and
 * `enforceLatency` ask for that; without them "proven_minimum" means the cheapest sizes that carry the load.
 */
export const size = (arch: Architecture, o: SizeOptions): SizerOutput => finish(sizing(arch, o));

/** `size`, in steps. */
export function* sizing(arch: Architecture, o: SizeOptions): Work<SizerOutput> {
  const first = yield* sizeConnected(arch, o);
  const out = o.mode === "optimise" && !o.micro && first.result?.issues.some((i) => i.code === "SLOW_BETWEEN_PEAKS") ? yield* sizeToPlanFor(arch, o, first) : first;
  const fragile = arch.constraints.requireN1 && o.mode === "optimise" && !o.micro && out.claim !== "proven_infeasible" && out.result && out.result.reliability.resilient !== true;
  return fragile ? yield* sizeToSurvive(arch, o, out) : out;
}

/** The cheapest sizes by the total count copies that only a peak needs for the peak alone. When the fewer copies between
 *  peaks would be too slow, the price to plan for has every copy on all month, and other sizes can be cheaper by that. */
function* sizeToPlanFor(arch: Architecture, o: SizeOptions, first: SizerOutput): Work<SizerOutput> {
  if (first.result!.verdict !== "FEASIBLE") return first;
  let out = first, evaluations = first.evaluations;
  for (const z of [
    // every copy on all month, and sizes whose fewer copies between peaks are still fast enough
    yield* sizeConnected({ ...arch, workload: { ...arch.workload, peakProvisioning: "always" } }, { ...o, known: undefined }),
    yield* sizeConnected(arch, { ...o, known: undefined, betweenPeaks: true }),
  ]) {
    evaluations += z.evaluations;
    const applied = z.architecture && applyAll(arch, z.mutations);
    if (!applied || !applied.ok) continue;
    const result = runEngine(applied.arch, { skipReliability: true }), mine = planningCost(result), best = planningCost(out.result!);
    if (result.verdict !== "FEASIBLE" || mine === null || best === null || mine >= best - 0.005) continue;
    out = { ...first, architecture: applied.arch, mutations: z.mutations, result, cost: result.monthlyCost.value, claim: "best_found", certificate: undefined };
  }
  return { ...out, evaluations };
}

function* sizeConnected(arch: Architecture, o: SizeOptions): Work<SizerOutput> {
  const first = yield* sizeOnce(arch, o);
  let out = first, evaluations = first.evaluations;
  const need: Record<string, number> = {};
  for (let guard = 0; guard < 10; guard++) {
    const short = (out.result?.limits ?? []).filter((l) => l.id.endsWith(".connections") && !l.passed && l.used.value! > (need[l.nodeIds[0]] ?? 0));
    if (!short.length) break;
    for (const l of short) need[l.nodeIds[0]] = l.used.value!;
    const next = yield* sizeOnce(arch, { ...o, minConnections: need });
    evaluations += next.evaluations;
    if (!next.result) break; // no tier accepts that many: keep the answer that says so
    out = next;
  }
  if (out === first) return first;
  // the first run's bound left the connections out, so it holds here too, and only a match with it is proof
  return { ...out, evaluations, lowerBound: first.lowerBound, claim: out.claim === "proven_minimum" && out.cost !== first.lowerBound ? "best_found" : out.claim };
}

/** Every check but the budget passes, and the design still passes after losing any one copy. */
const survives = (r: EngineResult): boolean => r.reliability.resilient === true && r.checks.every((c) => c.passed || c.id === "budget");

/** requireN1 with a response-time limit: a part that lost a copy is slower, so the sizes that just meet the limit may miss
 *  it then. Sized for a tighter limit, step by step, until the design survives the loss; then each part is taken down
 *  again while it still does. The sizes the design has now are a candidate too. */
function* sizeToSurvive(arch: Architecture, o: SizeOptions, first: SizerOutput): Work<SizerOutput> {
  let evaluations = first.evaluations, best: { arch: Architecture; result: EngineResult; cost: number } | null = null;
  const tryOut = (a: Architecture): boolean => {
    evaluations++;
    const result = runEngine(a, { firstLoss: true });
    if (!survives(result) || result.monthlyCost.value === null) return false;
    if (!best || result.monthlyCost.value < best.cost) best = { arch: a, result, cost: result.monthlyCost.value };
    return true;
  };
  tryOut(arch);
  const known = new Map<string, Option[]>();
  const limit = arch.constraints.maxLatencyMs;
  if (o.enforceLatency && limit != null) for (let i = 0, lo = 0, hi = limit; i < 8; i++) {
    const cap = (lo + hi) / 2, z = yield* sizeOnce({ ...arch, constraints: { ...arch.constraints, maxLatencyMs: cap } }, { ...o, known });
    evaluations += z.evaluations;
    const met = z.result?.checks.find((c) => c.id === "latency")?.passed, applied = z.architecture && applyAll(arch, z.mutations);
    if (!met || !applied || !applied.ok || tryOut(applied.arch)) lo = cap; else hi = cap; // too tight to reach, or it survives: loosen
  }
  let left = Math.max(12, Math.min(120, Math.floor(20_000 / (arch.nodes.length * arch.nodes.length + 1))));
  for (let again = true; again && left > 0;) {
    again = false;
    const from = best as { arch: Architecture; cost: number } | null;
    if (!from) break;
    for (const n of [...from.arch.nodes].sort((x, y) => cmpStr(x.id, y.id))) {
      const tiers = (getType(n.type)?.tiers ?? []).map(tierName), at = tiers.indexOf(tierName(n.tier.instanceSize ?? "")), before = best!.cost;
      for (const m of [...(n.tier.replicas > 1 ? [{ kind: "set_replicas" as const, node: n.id, replicas: n.tier.replicas - 1 }] : []), ...(at > 0 ? [{ kind: "set_tier" as const, node: n.id, tier: tiers[at - 1] }] : [])]) {
        if (left-- <= 0) break;
        yield;
        const down = applyAll(best!.arch, [m]);
        if (down.ok) tryOut(down.arch);
        if (best!.cost < before) { again = true; break; }
      }
    }
  }
  const won = best as { arch: Architecture; result: EngineResult; cost: number } | null;
  if (!won) return { ...first, evaluations };
  const mutations = won.arch.nodes.flatMap((n): Mutation[] => {
    const was = arch.nodes.find((x) => x.id === n.id)!;
    return [...(tierName(was.tier.instanceSize ?? "") !== tierName(n.tier.instanceSize ?? "") ? [{ kind: "set_tier" as const, node: n.id, tier: tierName(n.tier.instanceSize!) }] : []), ...(was.tier.replicas !== n.tier.replicas ? [{ kind: "set_replicas" as const, node: n.id, replicas: n.tier.replicas }] : [])];
  });
  const budget = arch.constraints.budgetMonthlyUSD, over = o.enforceBudget && budget != null && won.cost > budget;
  return { ...first, architecture: won.arch, mutations, result: won.result, cost: won.cost, claim: over ? "not_found" : "best_found", certificate: undefined, evaluations };
}

/** What a design should be planned at, a month: its total, or the price with the peak's capacity kept all month when the
 *  fewer copies that the total counts between peaks would miss the response-time limit. Options are ranked by this. */
export const planningCost = (r: EngineResult): number | null => (r.issues.some((i) => i.code === "SLOW_BETWEEN_PEAKS") ? r.costAlways.value : r.monthlyCost.value);

/** How much work the search for a cheaper mix under a latency limit may do: path calculations × the size of the design. */
const SEARCH_WORK = 15_000;

function* sizeOnce(arch: Architecture, o: SizeOptions): Work<SizerOutput> {
  const p = prepare(arch);
  const fail = (claim: SizerResult["claim"], extra: Partial<SizerOutput> = {}): SizerOutput => ({ architecture: null, mutations: [], cost: null, lowerBound: null, claim, evaluations: 0, result: null, ...extra });
  if (p.hasError || p.empty) return fail("not_found");
  const profile = arch.profile ?? "standard";
  const w = p.w;
  const a = analyse(p);
  const loads = peakLoads(a.shares, w.peak);
  let evaluations = 0;
  // the same buffered-load test as the engine (on shares, with its tolerance)
  const hasBuffered = (id: string) => { const s = a.shares.get(id)!; return s.rb + s.wb > 1e-12; };

  // requireN1: the engine's lose-one-replica pass reruns the design with retry-amplified loads and one replica of
  // a node removed. Its capacity and drain checks are per node, so the Sizer applies them per option: a node that
  // is not managed and is reached needs a second replica (or billed multi-AZ) and must pass at k − 1 under the
  // failure loads. The path-level latency part is left to the engine run in settle().
  const failLoads = w.requireN1 ? peakLoads(propagate(p, true).shares, w.peak) : null;
  const managed = (n: NNode) => n.type.capacity === "elastic" || !!n.type.managedRedundancy;
  const multiAZ = (n: NNode) => hasStandby(n.type, n.config, profile);
  const n1Ok = (n: NNode, row: ReturnType<typeof getPrice>, k: number): boolean => {
    if (!failLoads || managed(n) || !p.reached.has(n.id)) return true;
    if (k === 1) return multiAZ(n);
    const kk = caps(n.type, row!, k - 1, n.config, profile);
    return passesNode(burst(failLoads.get(n.id)!, kk, w), w, hasBuffered(n.id));
  };

  // the traffic between two peaks
  const quiet = { ...w, m: 1, peak: w.rps }, quietLoads = o.betweenPeaks ? peakLoads(a.shares, w.rps) : null;
  const evalOpt = (n: NNode, tier: string, tierIdx: number, k: number, l: Loads): Option => {
    evaluations++;
    const row = priceFor(tier, profile)!;
    const kk = caps(n.type, row, k, n.config, profile);
    const b = burst(l, kk, w);
    const net = networkUse(n.type, tier, k, l, n.hitPct, w, profile);
    const conns = o.minConnections?.[n.id];
    const accepts = conns === undefined ? null : maxConnections(n.type, tier, n.config);
    const feasible = passesNode(b, w, hasBuffered(n.id)) && n1Ok(n, row, k) && (!net || store(net.gbps, 4) <= net.limit) && (accepts === null || accepts >= conns!);
    const { B } = baseLatency(n.type, row, n.config, profile);
    const lat = a.onPath.has(n.id) ? latencyOf(n.type, B, b, kk, k, profile, l, n.config.cs2, n.config.observedLatency?.kneePct) : 0;
    const c = nodeCost(n.type, row, k, l, b, n.config, n.storageGb, w, profile, n.commitment);
    // how long it takes at the peak, and between peaks with the fewer copies the total counts then (the same when not asked)
    const atPeak = lat ?? Infinity;
    let quietly = atPeak;
    if (quietLoads && a.onPath.has(n.id) && Number.isFinite(atPeak)) {
      const l0 = quietLoads.get(n.id)!, k0 = caps(n.type, row, c.normalReplicas, n.config, profile);
      quietly = latencyOf(n.type, B, burst(l0, k0, quiet), k0, c.normalReplicas, profile, l0, n.config.cs2, n.config.observedLatency?.kneePct) ?? Infinity;
    }
    return { tier, tierIdx, replicas: k, cost: modeCost(c, w), latency: atPeak, quiet: quietly, feasible: feasible && lat !== null };
  };

  const better = (n: NNode) => (x: Option, y: Option) =>
    x.cost - y.cost || x.latency - y.latency || (x.tier === n.tierId ? 0 : 1) - (y.tier === n.tierId ? 0 : 1) || x.replicas - y.replicas || x.tierIdx - y.tierIdx;

  const chosen = new Map<string, Option>();
  const optionsOf = new Map<string, Option[]>();
  const sizable = new Set<string>();
  let capacityCert: SizerResult["certificate"] | undefined;
  /** nodes the mode holds at their current size although that size fails the node's checks */
  const stuck: string[] = [];

  /** capacity-feasible options of one node under a mode, cheapest first */
  const optionsFor = (n: NNode, l: Loads, mode: SizerMode): Option[] => {
    const opts: Option[] = [];
    const tiers = mode === "horizontal" || n.type.fixedTier ? [n.tierId] : o.micro ? n.type.tiers.slice(0, o.micro.maxTiers) : n.type.tiers;
    const maxR = o.primaryOnly?.includes(n.id) ? (w.requireN1 ? 2 : 1) : o.micro ? Math.min(o.micro.maxReplicas, n.type.maxReplicas) : n.type.maxReplicas;
    for (const tier of tiers) {
      const ti = n.type.tiers.indexOf(tier);
      const C = caps(n.type, getPrice(tier)!, 1, n.config, profile).C;
      // a type with no capacity limit has one replica; vertical mode keeps the count it was given
      // (two under requireN1, so that losing one is survivable)
      const one = failLoads && !managed(n) && p.reached.has(n.id) && !multiAZ(n) ? Math.min(2, maxR) : 1;
      const reps = mode === "vertical" ? [n.replicas] : C === null ? [one] : Array.from({ length: maxR }, (_, i) => i + 1);
      for (const k of reps) {
        const op = evalOpt(n, tier, ti, k, l);
        if (op.feasible) opts.push(op);
      }
    }
    return opts.sort(better(n));
  };

  // the lower bound is over every sizing of the topology, whatever the mode holds fixed
  const globalBest = new Map<string, Option | null>();
  for (const n of p.nodes) {
    const l = loads.get(n.id)!;
    const cur = evalOpt(n, n.tierId, n.type.tiers.indexOf(n.tierId), n.replicas, l);
    const all = o.known?.get(n.id) ?? optionsFor(n, l, "optimise");
    o.known?.set(n.id, all);
    yield;
    globalBest.set(n.id, all[0] ?? null);
    const inScope = o.mode === "optimise" || o.mode === "repair" || o.node === n.id;
    if (!inScope || (o.mode === "repair" && cur.feasible)) { chosen.set(n.id, cur); if (!cur.feasible) stuck.push(n.id); continue; }
    sizable.add(n.id);
    const opts = o.mode === "optimise" || o.mode === "repair" ? all : optionsFor(n, l, o.mode);
    optionsOf.set(n.id, opts);
    if (!opts.length) {
      if (!capacityCert) capacityCert = { kind: "capacity", node: n.id, figure: `node.${n.id}.load`, statement: failLoads ? `${capacityStatement(n, l)} (requireN1: it must also hold with one replica lost and retries applied.)` : capacityStatement(n, l) };
      chosen.set(n.id, cur);
      continue;
    }
    chosen.set(n.id, opts[0]);
  }

  const sys = systemCosts(p.nodes.map((n) => ({ type: n.type, loads: loads.get(n.id)! })), p.edges, a.edgeShares, (id) => p.byId.get(id)!.type, w, profile);
  const extras = sys.outCost + sys.zoneCost + (arch.lineItems ?? []).reduce((s, li) => { const r = priceFor(li.priceId, profile); return r ? s + cents(new Decimal(r.price).mul(li.quantity)) : s; }, 0);
  const sumCost = (m: Map<string, Option>) => cents([...m.values()].reduce((s, x) => s.plus(x.cost), new Decimal(0)).plus(extras));
  const toMutations = (m: Map<string, Option>): Mutation[] => {
    const out: Mutation[] = [];
    for (const n of [...p.nodes].sort((x, y) => cmpStr(x.id, y.id))) {
      const c = m.get(n.id)!;
      if (c.tier !== n.tierId) out.push({ kind: "set_tier", node: n.id, tier: tierName(c.tier) });
      if (c.replicas !== n.replicas) out.push({ kind: "set_replicas", node: n.id, replicas: c.replicas });
    }
    return out;
  };
  const settle = (m: Map<string, Option>, claim: SizerResult["claim"], lowerBound: number, cert?: SizerResult["certificate"]): SizerOutput => {
    const muts = toMutations(m);
    const applied = applyAll(arch, muts);
    if (!applied.ok) return fail("not_found", { evaluations });
    const result = runEngine(applied.arch, { skipReliability: true });
    // the Sizer sizes for capacity, drain and latency; with requireN1 the engine also checks resilience, which
    // the Sizer does not search over: a sizing that is not RESILIENT is reported as not found
    const n1Fails = w.requireN1 && result.reliability.resilient !== true;
    // a function's run time is billed on top of the sizes' own cost, and it falls when other parts get faster: the
    // cheapest sizes are then no longer proven to be the cheapest design, and the budget is tested on the real total
    const total = result.monthlyCost.value ?? 0;
    if (claim === "proven_minimum" && total > sumCost(m) + 0.005) claim = "best_found";
    if (claim !== "proven_infeasible" && o.enforceBudget && w.budget !== null && total > w.budget) claim = "not_found";
    // an AWS quota or payload limit is over its limit at every size, so no sizing of this topology passes
    const over = (result.limits ?? []).find((l) => !l.passed && l.sizeIndependent);
    if (over) return { architecture: applied.arch, mutations: muts, cost: result.monthlyCost.value, lowerBound, claim: "proven_infeasible", certificate: { kind: "limits", node: over.nodeIds[0], figure: `limit.${over.id}`, statement: `No sizing changes this: ${over.statement}` }, evaluations, result };
    if ((result.limits ?? []).some((l) => !l.passed)) return { architecture: applied.arch, mutations: muts, cost: result.monthlyCost.value, lowerBound, claim: "not_found", evaluations, result };
    return { architecture: applied.arch, mutations: muts, cost: result.monthlyCost.value, lowerBound, claim: n1Fails ? "not_found" : claim, certificate: n1Fails ? undefined : cert, evaluations, result };
  };

  if (capacityCert) return { ...fail("proven_infeasible", { evaluations }), certificate: capacityCert, lowerBound: null };

  // true lower bound: every node at its cheapest capacity-feasible option (null when some node has none)
  const gb = [...globalBest.values()];
  const lowerBound = gb.every((x) => x !== null) ? cents(gb.reduce((s, x) => s.plus(x!.cost), new Decimal(0)).plus(extras)) : null;
  const modeCostSum = sumCost(chosen);
  // a node held fixed by the mode that fails its checks: the result cannot pass, and nothing is proven
  if (stuck.length) return settle(chosen, "not_found", lowerBound ?? modeCostSum);
  /** proven only when the mode's answer reaches the topology-wide bound; otherwise it is the best within the mode */
  const minClaim = (cost: number): SizerResult["claim"] => (lowerBound !== null && cost === lowerBound ? "proven_minimum" : "best_found");
  // over budget at the cheapest sizes: no sizing passes, but the latency limit is still sized for below, so that the
  // design returned misses the budget alone when it can
  const broke = o.enforceBudget && w.budget !== null && modeCostSum > w.budget;
  const overBudget = (m: Map<string, Option>): SizerOutput => (lowerBound !== null && lowerBound > w.budget!
    ? settle(m, "proven_infeasible", lowerBound, { kind: "budget", figure: "total.cost", statement: `No sizing of this topology costs less than $${money(lowerBound)}, above the $${money(w.budget!)} budget.` })
    : settle(m, "not_found", lowerBound ?? modeCostSum));

  if (!(o.enforceLatency && w.maxLatency !== null)) return broke ? overBudget(chosen) : settle(chosen, minClaim(modeCostSum), lowerBound ?? modeCostSum);

  /** at the peak, between peaks, or the slower of the two for each part (longer than any request takes) */
  type When = "latency" | "quiet" | "slower";
  const timeOf = (x: Option, when: When) => (when === "slower" ? Math.max(x.latency, x.quiet) : x[when]);
  const latMap = (m: Map<string, Option>, when: When) => new Map(p.nodes.map((n) => { const t = timeOf(m.get(n.id)!, when); return [n.id, a.onPath.has(n.id) ? (Number.isFinite(t) ? t : null) : 0]; }));
  const wp = (m: Map<string, Option>, when: When = "latency") => worstPath(p, a, latMap(m, when));
  const limit = w.maxLatency;
  /** the figure the limit is compared with, as the engine works it out */
  const judged = (m: Map<string, Option>, when: When = "latency"): number | null => {
    const r = wp(m, when);
    const stat = w.latencyStat;
    if (r.worst === null || stat === "mean") return r.worst === null ? null : store(r.worst);
    return store(pathPercentile(r.worst, r.path.map((id) => timeOf(m.get(id)!, when)), EXPONENTIAL[stat], r.path.map((id) => (profile === "production" ? p.byId.get(id)!.config.observedLatency?.[stat] : undefined))));
  };
  const keeps = (m: Map<string, Option>, when: When) => { const v = judged(m, when); return v !== null && v <= limit; };
  // a request meets every part at the peak, or every part between peaks: each path is held to the limit by itself
  const within = (m: Map<string, Option>) => keeps(m, "latency") && (!quietLoads || keeps(m, "quiet"));
  if (within(chosen)) return broke ? overBudget(chosen) : settle(chosen, minClaim(modeCostSum), lowerBound ?? modeCostSum);

  // the fastest capacity-feasible time of each sizable node, at the peak and between peaks
  const ideal = (opts: Option[]): Option => {
    const f = [...opts].sort((x, y) => x.latency - y.latency || x.cost - y.cost)[0];
    return quietLoads ? { ...f, quiet: Math.min(...opts.map((x) => x.quiet)) } : f;
  };
  const fastest = new Map(chosen);
  for (const id of sizable) {
    const opts = optionsOf.get(id)!;
    fastest.set(id, ideal(opts));
  }
  if (!within(fastest)) {
    const ms = judged(fastest) ?? undefined;
    // the mean of a path only falls when a part gets faster; a percentile follows the path with the largest mean, which can change
    const proven = o.mode === "optimise" && w.latencyStat === "mean";
    const statement = `Even the fastest sizing that carries the load takes ${ms === undefined ? "longer than" : `${ms.toLocaleString("en-US")} ms ${{ mean: "on its worst path", p95: "at the 95th percentile of its worst path", p99: "at the 99th percentile of its worst path" }[w.latencyStat]}, above`} the ${limit} ms limit.`;
    if (broke) return { ...overBudget(chosen), fastestMs: ms };
    return { ...settle(chosen, proven ? "proven_infeasible" : "not_found", lowerBound ?? modeCostSum, { kind: "latency", figure: "path.worst.latency", statement }), fastestMs: ms };
  }

  // greedy: Pareto frontier per node, cheapest → fastest
  const frontier = new Map<string, Option[]>();
  for (const id of sizable) {
    const opts = [...optionsOf.get(id)!].sort((x, y) => x.cost - y.cost || x.latency - y.latency);
    const f: Option[] = [];
    for (const op of opts) if (quietLoads ? !f.some((x) => x.latency <= op.latency && x.quiet <= op.quiet) : !f.length || op.latency < f[f.length - 1].latency) f.push(op);
    frontier.set(id, f);
  }
  // the walk between peaks goes by the slower time of each part, which gives a first answer to beat
  const steps = quietLoads ? new Map([...frontier].map(([id, f]) => [id, f.reduce<Option[]>((l, x) => (!l.length || timeOf(x, "slower") < timeOf(l[l.length - 1], "slower") ? [...l, x] : l), [])])) : frontier;
  const cur = new Map(chosen);
  const pos = new Map([...sizable].map((id) => [id, 0]));
  for (let guard = 0; guard < 10_000; guard++) {
    const r = wp(cur, quietLoads ? "slower" : "latency");
    if (guard % 20 === 19) yield;
    if (within(cur)) break;
    let best: { id: string; gain: number } | null = null;
    for (const id of [...r.path].sort(cmpStr)) {
      if (!sizable.has(id)) continue;
      const f = steps.get(id)!, i = pos.get(id)!;
      if (i + 1 >= f.length) continue;
      const dCost = f[i + 1].cost - f[i].cost, dLat = timeOf(f[i], "slower") - timeOf(f[i + 1], "slower");
      const gain = dCost <= 0 ? Infinity : dLat / dCost;
      if (!best || gain > best.gain) best = { id, gain };
    }
    if (!best) break;
    pos.set(best.id, pos.get(best.id)! + 1);
    cur.set(best.id, steps.get(best.id)![pos.get(best.id)!]);
  }
  // the greedy walk can stop at a dearer mix: look through the others, cheapest first, dropping every branch that cannot
  // meet the limit even with the rest at their fastest, or cannot beat the best so far. Bounded, so a large design keeps
  // the best mix found by then.
  const vars = [...sizable].filter((id) => a.onPath.has(id) && frontier.get(id)!.length > 1).sort(cmpStr);
  const reached = within(cur);
  if (reached || quietLoads) {
    let left = Math.floor(SEARCH_WORK / (p.nodes.length + p.edges.length));
    const least = vars.map((id) => frontier.get(id)![0].cost);
    const restLeast = vars.map((_, i) => least.slice(i + 1).reduce((s, x) => s + x, 0));
    let bestCost = reached ? vars.reduce((s, id) => s + cur.get(id)!.cost, 0) : Infinity;
    const trial = new Map(cur);
    const fast = (from: number) => { for (let j = from; j < vars.length; j++) { const f = frontier.get(vars[j])!; trial.set(vars[j], quietLoads ? ideal(f) : f[f.length - 1]); } };
    const visit = function* (i: number, spent: number): Work<void> {
      const id = vars[i], f = frontier.get(id)!;
      for (const op of f) {
        if (left <= 0 || spent + op.cost + restLeast[i] >= bestCost - 0.005) return;
        fast(i + 1);
        trial.set(id, op);
        if (left-- % 50 === 0) yield;
        if (!within(trial)) continue;
        if (i < vars.length - 1) { yield* visit(i + 1, spent + op.cost); continue; }
        bestCost = spent + op.cost;
        for (const v of vars) cur.set(v, trial.get(v)!);
        return;
      }
    };
    if (vars.length) yield* visit(0, 0);
  }
  if (broke) return overBudget(cur);
  const found = sumCost(cur);
  const claim = o.enforceBudget && w.budget !== null && found > w.budget ? "not_found" : "best_found";
  return settle(cur, claim, lowerBound ?? modeCostSum);
}

const count = (v: number) => store(v).toLocaleString("en-US");
const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function capacityStatement(n: NNode, l: Loads): string {
  const w = l.ws + l.wb;
  if (n.type.replica) return `${n.id} cannot serve its load at any size: its ${count(w)} writes a second exceed what the largest tier's primary can take.`;
  return `${n.id} cannot serve its ${count(l.rs + l.ws + l.rb + l.wb)} requests a second at any tier and replica count.`;
}
