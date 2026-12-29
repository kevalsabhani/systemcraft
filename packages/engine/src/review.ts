// Reviewing a system that already runs: what its own measurements say, the engine's figures for it as it stands, and a
// ranked list of findings. Each finding has its evidence, the published rule behind it and, where the change can be
// modelled, the engine's cost, latency and availability after making it. No finding comes from a model or a guess.
import type { Architecture, Commitment, EngineResult, Mutation } from "@systemcraft/shared";
import { getPrice, PRODUCTION_TYPES, REVIEW, type ReviewRule } from "@systemcraft/knowledge";
import { analyse, peakLoads, runEngine } from "./engine";
import { caps, hasStandby } from "./formulas";
import { applyAll, clone } from "./mutations";
import { prepare, MAX_PEAK_MULTIPLIER, type NNode } from "./model";
import { size } from "./sizer";
import { cents, cmpStr, Decimal, store, sum } from "./util";

export interface Stat { avg: number; p99: number; max: number }
/** What was seen of one part. Everything is optional: a rule without its data says nothing. */
export interface PartObserved {
  /** requests a second to all copies together */
  rps?: Stat;
  /** percent */
  cpu?: Stat;
  memory?: Stat;
  /** milliseconds */
  latency?: Stat;
  hitRatePct?: number; errorsPct?: number; freeStoragePct?: number;
  backupDays?: number; publicAccess?: boolean; encrypted?: boolean; versioning?: boolean;
}
export type Observed = Record<string, PartObserved>;

export type FindingArea = "reliability" | "performance" | "security" | "cost";
export type Level = "high" | "medium" | "low";
export interface Fix { mutations: Mutation[]; commitments?: { node: string; value: Commitment }[] }
export interface Effect { cost: number; costDelta: number; latencyDelta: number | null; availability: number; verdict: EngineResult["verdict"] }
export interface Finding {
  id: string; rule: keyof typeof REVIEW.rules; area: FindingArea; severity: Level; effort: Level;
  title: string;
  /** the figures that led to it */
  evidence: string;
  /** what to do, and what it gives up */
  action: string;
  nodeIds: string[];
  /** from measurements, or worked out from the design alone */
  basis: "measured" | "calculated";
  source: ReviewRule;
  fix?: Fix;
  /** the design with only this fix, against the design as it is */
  effect?: Effect;
  /** USD a month, when it can be worked out but not applied to the design */
  estimatedSaving?: number;
}
export interface Review {
  /** the design in the production profile, set to what was measured */
  architecture: Architecture;
  result: EngineResult;
  findings: Finding[];
  notes: string[];
  measuredParts: number;
  /** every low- and medium-effort fix together, in an order that keeps the design working; savings overlap, so they do not add up */
  together: { architecture: Architecture; result: EngineResult; applied: string[] } | null;
}

const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const n1 = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 1 });
const RANK: Record<Level, number> = { high: 0, medium: 1, low: 2 };
/** CPU below this says little about where the limit is */
const MIN_CPU = 5;

export function applyFix(arch: Architecture, fix: Fix): Architecture | null {
  const r = applyAll(arch, fix.mutations);
  if (!r.ok) return null;
  const out = fix.mutations.length ? r.arch : clone(arch);
  for (const c of fix.commitments ?? []) { const n = out.nodes.find((x) => x.id === c.node); if (!n) return null; n.commitment = c.value; }
  return out;
}

/** The design set to what was measured: traffic, calls per request, and what each part can take. */
export function fitObserved(arch: Architecture, seen: Observed): { architecture: Architecture; notes: string[] } {
  const a: Architecture = { ...clone(arch), profile: "production" };
  const notes: string[] = [];
  const p = prepare(a);
  if (p.hasError || p.empty) return { architecture: a, notes };
  const entries = p.entries.filter((id) => seen[id]?.rps && seen[id].rps!.avg > 0);
  if (entries.length) {
    const avg = entries.reduce((s, id) => s + seen[id].rps!.avg, 0), peak = entries.reduce((s, id) => s + seen[id].rps!.p99, 0);
    a.workload.rps = Number(avg.toPrecision(3));
    a.workload.peakMultiplier = Math.min(MAX_PEAK_MULTIPLIER, Math.max(1, store(peak / avg)));
    if (p.entries.length > 1) {
      // requests enter in several places: each gets its measured part, and one without a measurement next to nothing
      for (const id of p.entries) a.nodes.find((n) => n.id === id)!.entryShare = entries.includes(id) ? seen[id].rps!.avg : avg * 1e-6;
      const unseen = p.entries.filter((id) => !entries.includes(id));
      if (unseen.length) notes.push(`No traffic was measured entering at ${unseen.map((id) => p.byId.get(id)!.label).join(", ")}, so almost none is counted there.`);
    }
    notes.push(`Traffic set to the measured ${n1(a.workload.rps)} requests a second on average, ${a.workload.peakMultiplier}× that at the 99th percentile.`);
  } else if (Object.values(seen).some((s) => s.cpu || s.rps)) notes.push(`The component where requests enter has no measured request rate, so the traffic is still the ${n1(a.workload.rps)} requests a second of the design. Findings about size depend on it.`);
  // calls per request: only where one connection feeds the part, so there is a single ratio to set
  for (const id of p.order) {
    const s = seen[id]?.rps, into = p.inc.get(id)!.filter((e) => !e.back && p.reached.has(e.from));
    if (!s || !(s.avg > 0) || into.length !== 1) continue;
    const now = runEngine(a, { skipReliability: true }).nodes.find((n) => n.nodeId === id)!, load = (now.totalRps.value ?? 0) / (a.workload.peakMultiplier ?? 1);
    const e = a.edges.find((x) => x.from === into[0].from && x.to === id)!;
    if (load > 0) { e.ratio = Math.min(1000, Number((into[0].ratio * (s.avg / load)).toPrecision(3))); e.traffic = into[0].traffic; delete e.ops; delete e.fanout; delete e.weight; delete e.callsPerRequest; }
  }
  // capacity: the CPU measured at the busy hour, against the use the engine works out for that hour
  const r = runEngine(a, { skipReliability: true });
  for (const n of a.nodes) {
    const cpu = seen[n.id]?.cpu, node = p.byId.get(n.id)!, used = r.nodes.find((x) => x.nodeId === n.id)?.utilisation?.value;
    const c = caps(node.type, node.row, 1, node.config, "production").C;
    if (!cpu || !used || c === null) continue;
    const rps = Number(((c * used) / Math.max(cpu.p99, MIN_CPU)).toPrecision(3));
    if (node.type.capacity === "chart_tier" && getPrice(node.tierId)?.capacityRps) n.config.measured = { rps, tier: node.tierId };
    else if (node.type.capacity === "user") n.config.capacityRpsPerReplica = rps;
    else if (node.type.capacity === "consumer") n.config.consumerRatePerReplica = rps;
  }
  return { architecture: a, notes };
}

const effectOf = (before: EngineResult, after: EngineResult): Effect => ({
  cost: after.monthlyCost.value!, costDelta: store(after.monthlyCost.value! - before.monthlyCost.value!),
  latencyDelta: after.latency.mean.value == null || before.latency.mean.value == null ? null : store(after.latency.mean.value - before.latency.mean.value),
  availability: after.reliability.availability.value!, verdict: after.verdict,
});

export function reviewDesign(input: Architecture, seen: Observed = {}): Review {
  const fitted = fitObserved(input, seen);
  const a = fitted.architecture, notes = fitted.notes;
  const result = runEngine(a);
  const measuredParts = Object.values(seen).filter((s) => s.cpu || s.rps || s.memory || s.latency).length;
  if (result.verdict === "INVALID" || !a.nodes.length) return { architecture: a, result, findings: [], notes: result.issues.filter((i) => i.severity === "error").map((i) => i.message), measuredParts, together: null };
  if (!measuredParts) notes.push("No measurements were given, so sizes are judged with the price chart's assumed capacities. Add metrics to judge them on what your system does.");
  if ((input.profile ?? "standard") !== "production") notes.push("Reviewed in the production profile, which adds the AWS charges and limits the price chart leaves out.");

  const p = prepare(a), total = result.monthlyCost.value!;
  const findings: Finding[] = [];
  const name = (n: NNode) => (n.label && n.label !== n.id ? n.label : n.id);
  const nodeResult = (id: string) => result.nodes.find((n) => n.nodeId === id)!;
  const failsLatency = result.checks.some((c) => c.id === "latency" && !c.passed);
  const add = (f: Omit<Finding, "source" | "effect"> & { need?: (e: Effect) => boolean }): boolean => {
    const { need, ...rest } = f;
    let effect: Effect | undefined;
    if (f.fix) { const x = applyFix(a, f.fix); if (!x) return false; effect = effectOf(result, runEngine(x)); if (effect.verdict === "INVALID" || (need && !need(effect))) return false; }
    findings.push({ ...rest, source: REVIEW.rules[f.rule], ...(effect ? { effect } : {}) });
    return true;
  };
  const costLevel = (saving: number): Level => (saving >= total * 0.2 ? "high" : saving >= total * 0.05 ? "medium" : "low");
  /** The design with every other part big enough and doubled. The Sizer gives no answer for one part while another
   *  fails, and in a system that runs something usually does: that is a finding of its own. */
  const othersFine = (arch: Architecture, id: string): Architecture => {
    const out = clone(arch);
    for (const x of out.nodes) {
      const n = p.byId.get(x.id);
      if (!n || x.id === id || n.type.capacity === "elastic" || n.type.managedRedundancy) continue;
      const over = (nodeResult(x.id).utilisation?.value ?? 0) > p.w.t;
      if (over) { delete x.config.measured; x.config.capacityRpsPerReplica = 1e9; }
      if (n.replicas === 1 && !hasStandby(n.type, n.config, "production")) { if (PRODUCTION_TYPES[n.type.id]?.standby !== undefined) x.config.multiAZ = true; else x.tier.replicas = Math.min(2, n.type.maxReplicas); }
    }
    return out;
  };
  /** the cheapest size of one part that passes; a part that has a spare copy keeps one */
  const resize = (arch: Architecture, n: NNode, spare: boolean): Mutation[] | null => {
    const s = size({ ...othersFine(arch, n.id), constraints: { budgetMonthlyUSD: null, maxLatencyMs: arch.constraints.maxLatencyMs, ...(spare ? { requireN1: true } : {}) } }, { mode: "node", node: n.id });
    const own = s.mutations.filter((m) => "node" in m && m.node === n.id);
    return s.architecture && own.length ? own : null;
  };
  const say = (n: NNode, ms: Mutation[]) => {
    const tier = ms.find((m) => m.kind === "set_tier"), reps = ms.find((m) => m.kind === "set_replicas");
    const id = tier?.kind === "set_tier" ? applyAll(a, [tier]) : null;
    const row = id?.ok ? getPrice(id.arch.nodes.find((x) => x.id === n.id)!.tier.instanceSize) : null;
    return [row ? `use the size "${row.size}"` : "", reps?.kind === "set_replicas" ? `run ${reps.replicas} ${reps.replicas === 1 ? "replica" : "replicas"} instead of ${n.replicas}` : ""].filter(Boolean).join(" and ");
  };
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  const idle = new Set<string>();
  /** parts that look too large only by calculation: neither shrunk nor committed to until they are measured */
  const unsure = new Set<string>();
  const trafficMeasured = p.entries.some((id) => (seen[id]?.rps?.avg ?? 0) > 0);
  for (const n of p.nodes) {
    const s = seen[n.id] ?? {}, r = nodeResult(n.id), cost = r.monthlyCost.value!, t = PRODUCTION_TYPES[n.type.id] ?? {};
    const spare = n.replicas > 1 && !hasStandby(n.type, n.config, "production");
    const basis = s.cpu || s.rps ? "measured" as const : "calculated" as const;

    // how it is set up matters whether or not anything uses it
    if (s.freeStoragePct !== undefined && s.freeStoragePct < REVIEW.freeStoragePct.medium) add({ id: `storage:${n.id}`, rule: "storage", area: "reliability", severity: s.freeStoragePct < REVIEW.freeStoragePct.high ? "high" : "medium", effort: "low", basis: "measured", nodeIds: [n.id],
      title: `${name(n)} is running out of disk`, evidence: `${n1(s.freeStoragePct)}% of its storage is free.`, action: "Add storage, or turn on storage autoscaling. A full database stops accepting writes." });
    if (s.backupDays === 0) add({ id: `backups:${n.id}`, rule: "backups", area: "reliability", severity: "high", effort: "low", basis: "measured", nodeIds: [n.id], title: `${name(n)} is not backed up`, evidence: "Automatic backups are off.", action: "Keep backups for at least 7 days, and practise restoring one." });
    if (s.publicAccess) add({ id: `exposed:${n.id}`, rule: "exposed", area: "security", severity: "high", effort: "medium", basis: "measured", nodeIds: [n.id], title: `${name(n)} can be reached from the internet`, evidence: "It is set to be publicly accessible.", action: "Turn public access off, and reach it from inside the network." });
    if (s.encrypted === false) add({ id: `encryption:${n.id}`, rule: "encryption", area: "security", severity: "medium", effort: "high", basis: "measured", nodeIds: [n.id], title: `${name(n)} is not encrypted at rest`, evidence: "Storage encryption is off.", action: "Copy a snapshot with encryption on and restore from it. An existing database cannot be switched over in place." });
    if (s.versioning === false) add({ id: `versioning:${n.id}`, rule: "versioning", area: "reliability", severity: "low", effort: "low", basis: "measured", nodeIds: [n.id], title: `${name(n)} keeps no old versions`, evidence: "Bucket versioning is off, so an overwritten or deleted file is gone.", action: "Turn on versioning, with a rule that deletes old versions after some weeks." });

    if (t.idleCpuPct !== undefined && s.cpu && s.cpu.max < t.idleCpuPct && (s.rps?.max ?? 0) < 0.01) {
      idle.add(n.id);
      add({ id: `idle:${n.id}`, rule: "idle", area: "cost", severity: costLevel(cost), effort: "medium", basis: "measured", nodeIds: [n.id], title: `${name(n)} looks idle`,
        evidence: `Its CPU never went above ${n1(s.cpu.max)}%, and it costs ${usd(cost)} a month.`, action: "Check that nothing still needs it, keep a backup of its data, then remove it.", fix: { mutations: [{ kind: "remove_node", node: n.id }] } });
      continue;
    }
    if (p.disconnected.has(n.id) && p.nodes.length > 1) { idle.add(n.id); continue; }

    const used = r.utilisation?.value ?? null, over = used !== null && used > p.w.t;
    if (over) {
      const ms = resize(a, n, spare);
      const worst = (basis === "measured" && s.cpu ? s.cpu.p99 : used!) >= REVIEW.criticalCpuPct;
      add({ id: `overloaded:${n.id}`, rule: "overloaded", area: "performance", severity: worst ? "high" : "medium", effort: "medium", basis: s.cpu ? "measured" : "calculated", nodeIds: [n.id],
        title: `${name(n)} is ${used! > 100 ? "overloaded" : "close to its limit"} at peak`,
        evidence: s.cpu ? `Its CPU reaches ${n1(s.cpu.p99)}% at the 99th percentile, above the ${n1(p.w.t)}% target.` : `It works at ${n1(used!)}% of its capacity at peak, above the ${n1(p.w.t)}% target.`,
        action: ms ? `${cap(say(n, ms))}.` : "No size of this component carries the load. Spread it over several, or take reads off it with a cache.", ...(ms ? { fix: { mutations: ms } } : {}) });
    } else if (used !== null && (s.memory?.p99 ?? 0) < REVIEW.busyMemoryPct) {
      const ms = resize(a, n, spare);
      const saves = (e: Effect) => -e.costDelta >= Math.max(REVIEW.minSaving.usd, cost * REVIEW.minSaving.share) && !(result.verdict === "FEASIBLE" && e.verdict !== "FEASIBLE") && !((e.latencyDelta ?? 0) > 0 && failsLatency);
      if (ms) {
        const after = applyFix(a, { mutations: ms }), e = after && effectOf(result, runEngine(after, { skipReliability: true }));
        if (e && saves(e) && !s.cpu) {
          // sized on the traffic someone entered and the chart's assumed capacity: something to measure, not a fix to make
          unsure.add(n.id);
          add({ id: `oversized:${n.id}`, rule: "oversized", area: "cost", severity: "low", effort: "medium", basis: "calculated", nodeIds: [n.id], title: `${name(n)} may be larger than it needs to be`,
            evidence: `It would work at ${n1(used)}% of an assumed capacity${trafficMeasured ? "" : ", at the traffic entered in the design"}. ${trafficMeasured ? "Its CPU was not measured." : "Neither the traffic nor its CPU was measured."}`,
            action: `Measure its CPU and memory over two busy weeks before changing it. If they agree, ${say(n, ms)}.`, fix: { mutations: ms } });
        } else if (e && saves(e)) add({ id: `oversized:${n.id}`, rule: "oversized", area: "cost", severity: costLevel(-e.costDelta), effort: "medium", basis: "measured", nodeIds: [n.id], title: `${name(n)} is larger than it needs to be`,
          evidence: `Its CPU reaches only ${n1(s.cpu!.p99)}% at the 99th percentile${s.cpu!.p99 < MIN_CPU ? `, counted here as ${MIN_CPU}% to be safe` : ""}.`,
          action: `${cap(say(n, ms))}.${s.memory ? "" : " Memory was not measured: check it first, as a smaller size has less."}${spare ? " It still survives losing one replica." : ""}`, fix: { mutations: ms } });
      }
    }
    if (s.memory && s.memory.p99 >= REVIEW.busyMemoryPct) add({ id: `memory:${n.id}`, rule: "oversized", area: "performance", severity: s.memory.p99 >= REVIEW.criticalCpuPct ? "high" : "medium", effort: "medium", basis: "measured", nodeIds: [n.id],
      title: `${name(n)} is short of memory`, evidence: `Its memory reaches ${n1(s.memory.p99)}% at the 99th percentile.`, action: "Use a size with more memory. The engine does not model memory, so test the new size." });

    // one copy, and nothing to take over from it
    if (result.reliability.spofNodeIds.includes(n.id)) {
      const standby = t.standby !== undefined;
      const mutations: Mutation[] = standby ? [{ kind: "set_setting", node: n.id, key: "multiAZ", value: true }] : [{ kind: "set_replicas", node: n.id, replicas: 2 }];
      add({ id: `single:${n.id}`, rule: "single", area: "reliability", severity: "high", effort: "low", basis: "calculated", nodeIds: [n.id], title: `Losing ${name(n)} stops the system`,
        evidence: "There is one replica, in one zone, and nothing takes over from it.", action: standby ? "Turn on Multi-AZ, which keeps a standby replica in another zone." : "Run a second replica in another zone.", fix: { mutations } });
    }
    if (n.type.trait === "buffer" && !n.config.hasDLQ && p.out.get(n.id)!.length > 0) add({ id: `dead_letters:${n.id}`, rule: "deadLetters", area: "reliability", severity: "medium", effort: "low", basis: "calculated", nodeIds: [n.id],
      title: `${name(n)} has no dead-letter queue`, evidence: "A message that always fails is retried until it expires, and is then lost.", action: "Send messages that fail five times to a dead-letter queue, and set an alarm on it.", fix: { mutations: [{ kind: "set_setting", node: n.id, key: "hasDLQ", value: true }] } });

    if (s.hitRatePct !== undefined && s.hitRatePct < REVIEW.hitRatePct) add({ id: `hit_rate:${n.id}`, rule: "cache", area: "performance", severity: "medium", effort: "medium", basis: "measured", nodeIds: [n.id], title: `${name(n)} misses too often`,
      evidence: `It answers ${n1(s.hitRatePct)}% of reads. AWS's goal is ${REVIEW.hitRatePct}% or more.`, action: "Look at which keys miss: a longer expiry, or caching more kinds of reads, usually helps." });
    if (s.errorsPct !== undefined && s.errorsPct >= REVIEW.errorsPct) add({ id: `errors:${n.id}`, rule: "errors", area: "reliability", severity: "high", effort: "medium", basis: "measured", nodeIds: [n.id], title: `${name(n)} returns many errors`,
      evidence: `${n1(s.errorsPct)}% of requests failed.`, action: "Find the cause in its logs before changing its size." });

    // a copy lost at peak leaves the others too busy
    if (n.replicas > 1 && !over && !hasStandby(n.type, n.config, "production") && n.type.capacity !== "elastic" && !n.type.managedRedundancy && used !== null && used * (n.replicas / (n.replicas - 1)) > 100) {
      const ms = resize(a, n, true);
      add({ id: `survive:${n.id}`, rule: "survive", area: "reliability", severity: "medium", effort: "low", basis, nodeIds: [n.id], title: `${name(n)} cannot lose a replica at peak`,
        evidence: `Its ${n.replicas} replicas work at ${n1(used)}% at peak, so without one of them the rest would be over 100%.`, action: ms ? `${cap(say(n, ms))}.` : "Add replicas until the load fits on one fewer.", ...(ms ? { fix: { mutations: ms } } : {}) });
    }
  }

  const loose = p.nodes.filter((n) => p.disconnected.has(n.id) && p.nodes.length > 1 && !findings.some((f) => f.id === `idle:${n.id}`));
  if (loose.length) add({ id: "unconnected", rule: "unconnected", area: "cost", severity: "low", effort: "low", basis: "calculated", nodeIds: loose.map((n) => n.id), title: `${loose.length} ${loose.length > 1 ? "components are" : "component is"} not connected to anything`,
    evidence: `${loose.slice(0, 8).map(name).join(", ")}${loose.length > 8 ? " and others" : ""}: ${usd(loose.reduce((s, n) => s + nodeResult(n.id).monthlyCost.value!, 0))} a month, and nothing in the design calls ${loose.length > 1 ? "them" : "it"}.`, action: "Draw the connection if something uses it, so that its load is counted. What nothing uses can go." });

  for (const l of result.limits ?? []) {
    if (l.passed && l.usedPct <= REVIEW.quotaPct) continue;
    const n = p.byId.get(l.nodeIds[0])!, ms = !l.passed && !l.sizeIndependent ? size(a, { mode: "node", node: n.id }).mutations.filter((m) => "node" in m && m.node === n.id) : [];
    const area = "performance" as const;
    add({ id: `limit:${l.id}`, rule: "limit", area, severity: l.passed ? "medium" : "high", effort: "low", basis: "calculated", nodeIds: l.nodeIds, title: l.passed ? `${name(n)} is close to an AWS limit` : `${name(n)} is over an AWS limit`,
      evidence: `${l.statement} That is ${n1(l.usedPct)}% of it.`, action: l.quota ? "Ask AWS to raise the quota before you need it. It can take days." : ms.length ? `${cap(say(n, ms))}.` : "Send less through this component, or split it.", ...(ms.length ? { fix: { mutations: ms } } : {}) });
  }
  const lat = result.checks.find((c) => c.id === "latency");
  if (lat && !lat.passed) add({ id: "latency", rule: "latency", area: "performance", severity: "high", effort: "medium", basis: "calculated", nodeIds: result.latency.criticalPath, title: "Requests are slower than your limit", evidence: lat.message, action: "The findings on this path, if any, are where to start." });

  // structural changes, tried one by one: worth naming when they make the system clearly cheaper or faster
  const loads = peakLoads(analyse(p).shares, p.w.peak);
  for (const n of p.nodes.filter((x) => x.type.trait === "sink" && !idle.has(x.id))) {
    const into = p.inc.get(n.id)!.filter((e) => e.mode === "sync" && !e.back), l = loads.get(n.id)!;
    // a cache in front of it, or beside it (the caller asks the cache first), already takes the reads
    const cached = into.some((e) => [e.from, ...p.out.get(e.from)!.map((x) => x.to)].some((id) => p.byId.get(id)!.type.trait === "read_absorber"));
    if (!into.length || cached) continue;
    if (l.rs + l.rb > 0 && caps(n.type, n.row, n.replicas, n.config, "production").C !== null) {
      const added = applyAll(a, [{ kind: "insert_cache", before: n.id }]);
      if (added.ok) {
        const after = resize(added.arch, n, false) ?? [], fix = { mutations: [{ kind: "insert_cache", before: n.id } as Mutation, ...after] };
        add({ id: `cache:${n.id}`, rule: "cache", area: "performance", severity: "medium", effort: "high", basis: "calculated", nodeIds: [n.id], title: `A cache would take most reads off ${name(n)}`,
          evidence: `${n1((100 * (l.rs + l.rb)) / (l.rs + l.rb + l.ws + l.wb))}% of its load is reads, and none are cached.`, action: `Put a cache in front of it${after.length ? `, then ${say(n, after)}` : ""}. Reads can then be slightly out of date, and an 80% hit ratio is assumed.`, fix,
          need: (e) => e.costDelta <= -total * 0.05 || (e.latencyDelta !== null && e.latencyDelta <= -0.2 * (result.latency.mean.value ?? 0)) || (result.verdict === "INFEASIBLE" && e.verdict === "FEASIBLE") });
      }
    }
  }

  // paying less for the same thing
  const steady = p.nodes.filter((n) => !idle.has(n.id) && !unsure.has(n.id) && (n.commitment ?? "on_demand") === "on_demand" && n.type.pricing.some((r) => r.driver === "replica_months" || r.driver === "primary_months") && PRODUCTION_TYPES[n.type.id]?.commitment?.ri_1y && (p.w.m === 1 || p.w.prov === "always" || !n.type.scalesOnDemand));
  if (steady.length) {
    const fix: Fix = { mutations: [], commitments: steady.map((n) => ({ node: n.id, value: "ri_1y" as Commitment })) }, x = applyFix(a, fix);
    const saving = x ? cents(new Decimal(total).minus(runEngine(x, { skipReliability: true }).monthlyCost.value!)) : 0;
    if (saving >= REVIEW.minSaving.usd) add({ id: "commitment", rule: "commitment", area: "cost", severity: costLevel(saving), effort: "low", basis: "calculated", nodeIds: steady.map((n) => n.id), title: "Always-on components are paid for by the hour",
      evidence: `${steady.map(name).join(", ")} ${steady.length > 1 ? "run" : "runs"} all month at the on-demand price.`, action: "Change sizes first, then commit to what is left for one year with nothing upfront. You pay for it even if you stop using it.", fix });
  }
  const lines = (test: (l: EngineResult["costLines"][number]) => boolean) => sum(result.costLines.filter(test).map((l) => l.cost.value!));
  const manual = (id: string, rule: Finding["rule"], saving: number, f: Pick<Finding, "title" | "evidence" | "action" | "effort" | "nodeIds">) => {
    if (saving >= REVIEW.minSaving.usd) findings.push({ id, rule, area: "cost", severity: costLevel(saving), basis: "calculated", source: REVIEW.rules[rule], estimatedSaving: store(saving), ...f });
  };
  const arm = p.nodes.filter((n) => PRODUCTION_TYPES[n.type.id]?.armFactor && !idle.has(n.id));
  manual("arm", "arm", arm.reduce((s, n) => s.plus(new Decimal(1).minus(PRODUCTION_TYPES[n.type.id]!.armFactor!).mul(lines((l) => l.nodeId === n.id && l.priceId === n.tierId))), new Decimal(0)).toNumber(), { title: "Containers could run on ARM processors", evidence: `${arm.map(name).join(", ")} ${arm.length > 1 ? "are" : "is"} priced on x86. ARM costs 20% less.`, action: "Build the images for ARM and test them. Programs that ship x86 binaries need another build.", effort: "medium", nodeIds: arm.map((n) => n.id) });
  const logs = lines((l) => l.priceId === "logs.ingest");
  if (logs >= total * 0.05) manual("logs", "logs", new Decimal(1).minus(REVIEW.cheaperLogs).mul(logs).toNumber(), { title: "Logs are a large part of the bill", evidence: `Writing logs costs ${usd(logs)} a month, ${n1((100 * logs) / total)}% of the total.`, action: "Log less for each request, or use CloudWatch's cheaper log class for logs that no alarm reads. A log group's class cannot be changed later.", effort: "low", nodeIds: [] });
  const nat = lines((l) => l.priceId.startsWith("nat.")), near = p.nodes.filter((n) => PRODUCTION_TYPES[n.type.id]?.gatewayEndpoint);
  if (nat > 0 && near.length) findings.push({ id: "endpoint", rule: "endpoint", area: "cost", severity: "low", effort: "low", basis: "calculated", source: REVIEW.rules.endpoint, nodeIds: near.map((n) => n.id), title: "Storage traffic may pass through a NAT gateway",
    evidence: `The design pays for a NAT gateway and uses ${near.map(name).join(", ")}.`, action: "Add a gateway endpoint. It is free, and that traffic no longer pays for each GB. The saving depends on how much there is." });

  const saves = (f: Finding) => (f.effect ? Math.max(0, -f.effect.costDelta) : f.estimatedSaving ?? 0);
  findings.sort((x, y) => RANK[x.severity] - RANK[y.severity] || saves(y) - saves(x) || cmpStr(x.id, y.id));
  return { architecture: a, result, findings, notes, measuredParts, together: combine(a, result, findings) };
}

/** The fixes together: what makes the system safe first, then what makes it cheaper, dropping any that would undo another. */
function combine(a: Architecture, before: EngineResult, findings: Finding[]): Review["together"] {
  const order: Finding["rule"][] = ["idle", "overloaded", "limit", "single", "survive", "deadLetters", "oversized", "commitment"];
  let arch = a, r = before;
  const applied: string[] = [];
  const failed = (x: EngineResult) => x.checks.filter((c) => !c.passed).length;
  for (const f of order.flatMap((k) => findings.filter((x) => x.rule === k && x.fix && x.effort !== "high" && x.basis))) {
    // a removal is for the person to confirm, and a smaller size needs a measurement, so neither is in the bundle
    if (f.rule === "idle" || (f.rule === "oversized" && f.basis !== "measured")) continue;
    const ms = f.fix!.mutations.filter((m) => !(f.area !== "cost" && m.kind === "set_replicas" && arch.nodes.find((n) => n.id === m.node)!.tier.replicas >= m.replicas));
    if (!ms.length && !f.fix!.commitments) continue;
    const next = applyFix(arch, { ...f.fix!, mutations: ms });
    if (!next) continue;
    const nr = runEngine(next);
    if (nr.verdict === "INVALID" || failed(nr) > failed(r) || nr.reliability.spofNodeIds.length > r.reliability.spofNodeIds.length || (f.area === "cost" && nr.monthlyCost.value! >= r.monthlyCost.value!)) continue;
    arch = next; r = nr; applied.push(f.id);
  }
  return applied.length ? { architecture: arch, result: r, applied } : null;
}

/** The figures of one series of measurements. */
export function statOf(values: number[]): Stat | undefined {
  const v = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!v.length) return undefined;
  return { avg: v.reduce((s, x) => s + x, 0) / v.length, p99: v[Math.min(v.length - 1, Math.ceil(0.99 * v.length) - 1)], max: v[v.length - 1] };
}
