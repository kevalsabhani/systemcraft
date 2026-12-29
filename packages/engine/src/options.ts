// Building the options a question sets side by side: a design changed step by step and sized, read replicas at their
// cheapest, every overloaded part sized one way, and the cheapest single change. The AI layer words the answers; every
// search over designs is here, where it can be tested without it.
import type { Architecture, EngineResult, Mutation, ScenarioRequest, ScenarioStep } from "@systemcraft/shared";
import { getType, insertType } from "@systemcraft/knowledge";
import { runEngine } from "./engine";
import { tierName } from "./model";
import { applyMutation, clone, describeMutation, listCacheRemovals, mutationId, parseMutationId } from "./mutations";
import { planningCost, sizing as sizingWork } from "./sizer";
import { Decimal, finish, finishPausing, type Work } from "./util";

export function* runStepsWork(base: Architecture, steps: ScenarioStep[], sizing: ScenarioRequest["sizing"], mutationById?: (id: string) => Mutation | null, consistent = false): Work<{ arch: Architecture; mutations: Mutation[]; claim: string | null; error?: string }> {
  let arch = clone(base);
  const all: Mutation[] = [];
  const apply = (m: Mutation) => { const r = applyMutation(arch, m); if (!r.ok) throw new Error(`${mutationId(m)}: ${r.reason}`); arch = r.arch; all.push(m); };
  try {
    for (const s of steps) {
      if (s.kind === "surge") apply({ kind: "set_workload", key: "peakMultiplier", value: s.level });
      else if (s.kind === "billing") apply({ kind: "set_workload", key: "peakProvisioning", value: s.mode });
      else if (s.kind === "transfer") apply({ kind: "set_workload", key: "includeTransferOut", value: s.on });
      else if (s.kind === "mutation") { const m = mutationById ? mutationById(s.id) : parseMutationId(s.id); if (!m) throw new Error(`unknown change ${s.id}`); apply(m); }
      else if (s.kind === "scale") {
        const z = yield* sizingWork(arch, { mode: s.direction === "cheapest" ? "node" : s.direction, node: s.node });
        if (!z.architecture) throw new Error(`${s.node} cannot be sized ${s.direction}ly: ${z.certificate?.statement ?? z.claim}`);
        for (const m of z.mutations) apply(m);
      }
    }
    let claim: string | null = null;
    if (sizing !== "none") {
      // within the stated budget and latency limit first, so an option passes whenever a sizing that passes exists
      // (sizing for capacity alone would say "no option passes" while cheap passing fixes exist)
      // reads that must be current go to the primary: databases are sized without read copies while that passes
      const primaryOnly = consistent ? arch.nodes.filter((n) => getType(n.type)?.replica).map((n) => n.id) : [];
      let z = yield* sizingWork(arch, { mode: sizing, enforceBudget: true, enforceLatency: true, ...(primaryOnly.length ? { primaryOnly } : {}) });
      if (primaryOnly.length && z.result?.verdict !== "FEASIBLE") {
        const loose = yield* sizingWork(arch, { mode: sizing, enforceBudget: true, enforceLatency: true });
        if (loose.result?.verdict === "FEASIBLE") z = loose;
      }
      if (sizing === "repair" && z.result?.verdict !== "FEASIBLE") {
        const o = yield* sizingWork(arch, { mode: "optimise", enforceBudget: true, enforceLatency: true });
        if (o.result?.verdict === "FEASIBLE") z = o;
      }
      if (!z.architecture) z = yield* sizingWork(arch, { mode: sizing });
      claim = z.claim;
      if (z.architecture) for (const m of z.mutations) apply(m);
    }
    return { arch, mutations: all, claim };
  } catch (e) {
    return { arch, mutations: all, claim: null, error: (e as Error).message };
  }
}

/** Each search here comes in steps ("…Work"), so that a server can answer other requests between two; these two do it in one go. */
export const runSteps = (...a: Parameters<typeof runStepsWork>) => finish(runStepsWork(...a));
export const queueOptions = (...a: Parameters<typeof queueOptionsWork>) => finish(queueOptionsWork(...a));

/** The component type a change brings in, or null. */
export function typeAdded(m: Mutation): string | null {
  return m.kind === "insert_cache" ? insertType("cache").id : m.kind === "insert_queue" ? insertType("queue").id : m.kind === "swap_type" ? m.toType : m.kind === "add_node" ? m.node.type : null;
}

/** The read-replica option at its best: the cheapest tier and count of two or more copies that passes, everything else
 *  as sized. Adding a replica on top of a database already enlarged for the surge made the option look dearer than it is. */
export function* cheapestReplicasWork(arch: Architecture, id: string): Work<ScenarioStep[] | null> {
  const node = arch.nodes.find((n) => n.id === id)!;
  const type = getType(node.type);
  if (!type) return null;
  let best: { cost: number; steps: ScenarioStep[] } | null = null;
  for (const tier of type.tiers) {
    for (let k = 2; k <= type.maxReplicas; k++) {
      const steps: ScenarioStep[] = [
        ...(tierName(tier) === tierName(node.tier.instanceSize) ? [] : [{ kind: "mutation" as const, id: `set_tier:${id}:${tierName(tier)}` }]),
        ...(k === node.tier.replicas ? [] : [{ kind: "mutation" as const, id: `set_replicas:${id}:${k}` }]),
      ];
      const r = runSteps(arch, steps, "none");
      yield;
      if (r.error) break;
      const res = runEngine(r.arch, { skipReliability: true, skipDigest: true });
      if (res.verdict !== "FEASIBLE" || res.monthlyCost.value === null) continue;
      if (!best || res.monthlyCost.value < best.cost) best = { cost: res.monthlyCost.value, steps };
      break; // more copies of the same tier only cost more
    }
  }
  return best?.steps ?? null;
}

/** One part on a bigger machine or given more copies, of the tier it has when that passes and of another when it does
 *  not, at the cheapest that passes, everything else as sized; null when that one step cannot pass. A store that copies its data keeps the copies it has when it is made
 *  bigger, because each of them holds everything; any other part takes as many of the bigger machines as it needs. */
export function* cheapestOneWayWork(arch: Architecture, id: string, way: "bigger" | "more", now: { instanceSize?: string | null; replicas: number }): Work<ScenarioStep[] | null> {
  const node = arch.nodes.find((n) => n.id === id), type = node && getType(node.type);
  if (!type) return null;
  const own = type.tiers.map(tierName), kept = tierName(now.instanceSize ?? type.tiers[0]);
  const passed = new Set<string>();
  const more = (tiers: string[]) => tiers.flatMap((t) => Array.from({ length: Math.max(0, type.maxReplicas - now.replicas) }, (_, i) => [t, now.replicas + 1 + i] as const));
  const tries = way === "bigger" ? own.slice(Math.max(0, own.indexOf(kept)) + 1).flatMap((t) => (type.replica ? [now.replicas] : Array.from({ length: type.maxReplicas }, (_, i) => i + 1)).map((k) => [t, k] as const)) : more([kept]);
  let best: { cost: number; steps: ScenarioStep[] } | null = null;
  // more copies of the size it has first; when no number of those passes, more copies of another size
  for (const [tier, k] of way === "more" && !type.fixedTier ? [...tries, ...more(own.filter((t) => t !== kept))] : tries) {
    if (passed.has(tier)) continue; // further copies only cost more
    if (way === "more" && tier !== kept && passed.has(kept)) break;
    const steps: ScenarioStep[] = [{ kind: "mutation", id: `set_tier:${id}:${tier}` }, { kind: "mutation", id: `set_replicas:${id}:${k}` }];
    yield;
    const r = runSteps(arch, steps, "none");
    if (r.error) continue;
    const res = runEngine(r.arch, { skipReliability: true, skipDigest: true });
    if (res.verdict !== "FEASIBLE" || res.monthlyCost.value === null) continue;
    passed.add(tier);
    if (!best || res.monthlyCost.value < best.cost) best = { cost: res.monthlyCost.value, steps };
  }
  return best?.steps ?? null;
}

/** What sizing one way could not do: a part no size saves, a part sized the other way instead, a path still too slow. */
export type SizingNote = { kind: "cannot_cope" | "other_way"; node: string } | { kind: "still_slow" };

/** Every overloaded part sized one way (bigger machines, or more copies). A part that cannot go that way (largest
 *  tier reached, or write-bound) gets its cheapest size instead, and the note says so. */
export function* sizeEveryOverloadedWork(start: Architecture, kind: "vertical" | "horizontal", only?: string[]): Work<{ arch: Architecture; mutations: Mutation[]; notes: SizingNote[]; resized: string[] }> {
  let cur = start;
  const mutations: Mutation[] = [];
  const notes: SizingNote[] = [];
  const resized: string[] = [];
  const r = runEngine(start);
  const asked = (id: string) => !only || only.includes(id);
  const target = r.figures["input.target_utilisation"]?.value ?? 100;
  // an overloaded part first; the parts that make the path too slow are taken below
  const over = r.nodes.filter((n) => n.capacity?.value != null && (n.utilisationSync?.value ?? n.utilisation?.value ?? 0) > target && asked(n.nodeId)).map((n) => n.nodeId).sort();
  for (const id of over) {
    let z = yield* sizingWork(cur, { mode: kind, node: id });
    if (!z.architecture || z.claim === "proven_infeasible") {
      const alt = yield* sizingWork(cur, { mode: "node", node: id });
      if (!alt.architecture) { notes.push({ kind: "cannot_cope", node: id }); continue; }
      notes.push({ kind: "other_way", node: id });
      z = alt;
    }
    cur = z.architecture!;
    mutations.push(...z.mutations);
    resized.push(id);
  }
  // still too slow: the same kind of step, one part at a time, each time the one that takes most off the worst path
  for (let i = 0; i < 24; i++) {
    const now = runEngine(cur, { skipReliability: true, skipDigest: true });
    const late = now.checks.find((c) => c.id === "latency");
    if (!late || late.passed || late.state === "NOT_APPLICABLE" || now.latency.mean.value === null) break;
    let best: { arch: Architecture; m: Mutation; ms: number; id: string } | null = null;
    for (const id of now.latency.criticalPath.filter(asked)) {
      const n = cur.nodes.find((x) => x.id === id)!, t = getType(n.type);
      if (!t) continue;
      const names = t.tiers.map(tierName), next = names[names.indexOf(tierName(n.tier.instanceSize)) + 1];
      const m: Mutation | null = kind === "vertical" ? (next && !t.fixedTier ? parseMutationId(`set_tier:${id}:${next}`) : null) : n.tier.replicas < t.maxReplicas ? parseMutationId(`set_replicas:${id}:${n.tier.replicas + 1}`) : null;
      const ap = m && applyMutation(cur, m);
      if (!m || !ap || !ap.ok) continue;
      yield;
      const ms = runEngine(ap.arch, { skipReliability: true, skipDigest: true }).latency.mean.value;
      if (ms !== null && ms < now.latency.mean.value - 0.005 && (!best || ms < best.ms)) best = { arch: ap.arch, m, ms, id };
    }
    if (!best) { notes.push({ kind: "still_slow" }); break; }
    cur = best.arch;
    mutations.push(best.m);
    if (!resized.includes(best.id)) resized.push(best.id);
  }
  return { arch: cur, mutations, notes, resized };
}

/** A change that puts a part without strong consistency where the design had it, or in front of it. */
export function givesUpConsistency(arch: Architecture, m: Mutation): boolean {
  const weak = (type: string | undefined) => { const c = type ? getType(type)?.attributes.consistency : undefined; return !!c && c !== "strong" && c !== "not_applicable"; };
  return weak(typeAdded(m) ?? undefined) && !(m.kind === "swap_type" && weak(arch.nodes.find((n) => n.id === m.node)?.type));
}

/** The cheapest single change that passes every check once sized, or null. `pause` lets a server answer others between two. */
export async function cheapestChange(arch: Architecture, changes: Iterable<Mutation>, first: ScenarioStep[], pause?: () => Promise<void>, refused: string[] = [], consistent = false): Promise<{ steps: ScenarioStep[]; label: string; cost: number } | null> {
  let best: { steps: ScenarioStep[]; label: string; cost: number } | null = null;
  for (const m of changes) {
    await pause?.();
    // a queue is tried as each kind there is: the managed one can cost more than the change saves, and a broker less
    if (m.kind === "insert_queue") {
      const q = (await finishPausing(queueOptionsWork(arch, m, first), pause)).find((o) => o.cost !== null && !refused.includes(o.type));
      if (q && (!best || q.cost! < best.cost)) best = { steps: q.steps, label: q.label, cost: q.cost! };
      continue;
    }
    const r = await finishPausing(runStepsWork(arch, [...first, { kind: "mutation", id: mutationId(m) }], "optimise", undefined, consistent), pause);
    if (r.error) continue;
    const res = runEngine(r.arch, { skipReliability: true }), cost = planningCost(res);
    if (res.verdict === "FEASIBLE" && cost !== null && (!best || cost < best.cost)) best = { steps: [...first, { kind: "mutation", id: mutationId(m) }], label: describeMutation(m, arch), cost };
  }
  return best;
}

/** The parts that make a read return old data: caches that answer for a store, stores that are not strongly consistent, and
 *  databases that need their read copies to carry the load (one copy, or two under the rule to survive losing one, can stand by). */
export function staleParts(arch: Architecture): { caches: string[]; stores: string[]; copies: string[] } {
  const caches = listCacheRemovals(arch).flatMap((m) => (m.kind === "bypass_node" ? [m.node] : []));
  const stores = arch.nodes.filter((n) => { const t = getType(n.type); return t?.role === "datastore" && t.attributes.consistency !== "strong" && t.attributes.consistency !== "not_applicable"; }).map((n) => n.id);
  const copies = arch.nodes.filter((n) => getType(n.type)?.replica && n.tier.replicas > (arch.constraints?.requireN1 ? 2 : 1)).map((n) => n.id);
  return { caches, stores, copies };
}

/** The changes that leave a design with no such part: caches out, and each weak store swapped for a strongly consistent one. */
export function consistentSteps(arch: Architecture, leave: string[] = []): ScenarioStep[] {
  const { caches, stores, copies } = staleParts(arch), steps: ScenarioStep[] = [];
  for (const id of copies) steps.push({ kind: "mutation", id: `set_replicas:${id}:${arch.constraints?.requireN1 ? 2 : 1}` });
  for (const id of stores) { const to = getType(arch.nodes.find((n) => n.id === id)!.type)!.swapTargets.find((t) => getType(t)?.attributes.consistency === "strong"); if (to) steps.push({ kind: "mutation", id: `swap_type:${id}:${to}` }); }
  for (const id of caches) if (!leave.includes(id)) steps.push({ kind: "mutation", id: `bypass_node:${id}` });
  return steps;
}

/** A queue on one edge as the plain managed kind and as each other kind it can be swapped for, cheapest passing first. */
export function* queueOptionsWork(arch: Architecture, m: Mutation, first: ScenarioStep[]): Work<{ steps: ScenarioStep[]; label: string; type: string; cost: number | null }[]> {
  const put = applyMutation(arch, m);
  if (!put.ok) return [];
  const added = put.arch.nodes.find((n) => !arch.nodes.some((x) => x.id === n.id));
  if (!added) return [];
  const others = (getType(added.type)?.swapTargets ?? []).filter((t) => getType(t)?.trait === getType(added.type)!.trait);
  const all: { steps: ScenarioStep[]; label: string; type: string; cost: number | null }[] = [];
  for (const type of [added.type, ...others]) {
    const steps: ScenarioStep[] = [...first, { kind: "mutation", id: mutationId(m) }, ...(type === added.type ? [] : [{ kind: "mutation" as const, id: `swap_type:${added.id}:${type}` }])];
    const r = yield* runStepsWork(arch, steps, "optimise"), res = r.error ? null : runEngine(r.arch, { skipReliability: true });
    all.push({ steps, label: `${describeMutation(m, arch)}${type === added.type ? "" : `, as a ${getType(type)!.label}`}`, type, cost: res?.verdict === "FEASIBLE" ? planningCost(res) : null });
  }
  return all.sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity)); // equal costs keep their order
}

/** `a` passes every check and costs less than each of the others that pass, by at least a cent. */
export function cheaperThanAll(a: EngineResult, others: EngineResult[]): boolean {
  const cost = (r: EngineResult) => { const c = planningCost(r); return r.verdict === "FEASIBLE" && c !== null ? new Decimal(c) : null; }, mine = cost(a);
  return mine !== null && others.every((o) => { const c = cost(o); return c === null || c.minus(mine).gte(0.01); });
}

/** The design saves under `share` of its own cost against `other`: too little to be worth new parts. */
export function smallSaving(design: EngineResult, other: EngineResult, share = 0.05): boolean {
  const a = planningCost(design), b = planningCost(other);
  return a !== null && b !== null && new Decimal(b).minus(a).lt(new Decimal(a).mul(share));
}

/** Keeping the peak's capacity all month costs more than taking it down between peaks. */
export const costsMoreKept = (r: EngineResult): boolean => r.costAlways.value !== null && r.monthlyCost.value !== null && new Decimal(r.costAlways.value).minus(r.monthlyCost.value).gte(0.01);
