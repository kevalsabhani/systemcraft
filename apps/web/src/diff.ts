// Structural difference between two designs, as mutations (described in plain words by describeMutation).
// This compares settings only; every figure difference shown in the UI comes from compare().
import type { Architecture, ArchEdge, Mutation, NodeConfig } from "@systemcraft/shared";
import { edgeId, resolveTier } from "@systemcraft/engine";

const trafficOf = (e: ArchEdge) => e.traffic ?? (e.ops === "read" ? "read" : e.ops === "write" ? "write" : "both");
const ratioOf = (e: ArchEdge) => e.ratio ?? e.callsPerRequest ?? 1;
const replicasOf = (n: Architecture["nodes"][number]) => (n.config.readReplicas && n.tier.replicas === 1 ? 1 + n.config.readReplicas : n.tier.replicas);

const SETTINGS: (keyof NodeConfig)[] = ["cacheHitRatio", "storageGb", "consumerRatePerReplica", "capacityRpsPerReplica", "multiAZ", "azCount"];
const GROUPS = ["units", "work", "observedLatency"] as const;
const WORKLOAD_KEYS = ["rps", "readRatio", "avgPayloadKB", "peakMultiplier", "peakDurationMin", "peaksPerMonth", "completionWindowMin", "peakProvisioning", "includeTransferOut", "logKbPerRequest", "peakHoursPerDay"] as const;
const CONSTRAINT_KEYS = ["budgetMonthlyUSD", "maxLatencyMs", "maxUtilisation", "requireN1"] as const;

export function designDiff(a: Architecture, b: Architecture): Mutation[] {
  const out: Mutation[] = [];
  const an = new Map(a.nodes.map((n) => [n.id, n]));
  const bn = new Map(b.nodes.map((n) => [n.id, n]));
  for (const n of a.nodes) if (!bn.has(n.id)) out.push({ kind: "remove_node", node: n.id });
  for (const n of b.nodes) {
    const o = an.get(n.id);
    if (!o) { out.push({ kind: "add_node", node: n }); continue; }
    if (o.type !== n.type) out.push({ kind: "swap_type", node: n.id, toType: n.type });
    if (resolveTier(o.tier.instanceSize) !== resolveTier(n.tier.instanceSize)) out.push({ kind: "set_tier", node: n.id, tier: n.tier.instanceSize });
    if (replicasOf(o) !== replicasOf(n)) out.push({ kind: "set_replicas", node: n.id, replicas: replicasOf(n) });
    for (const k of SETTINGS) {
      const x = o.config[k], y = n.config[k];
      if (x !== y && y !== undefined) out.push({ kind: "set_setting", node: n.id, key: k, value: y as number | boolean | string });
    }
    for (const k of GROUPS) {
      const x = (o.config[k] ?? {}) as Record<string, number | undefined>, y = (n.config[k] ?? {}) as Record<string, number | undefined>;
      for (const f of new Set([...Object.keys(x), ...Object.keys(y)])) if (x[f] !== y[f]) out.push({ kind: "set_figure", node: n.id, key: k, field: f, value: y[f] ?? null });
    }
  }
  const ae = new Map(a.edges.map((e) => [edgeId(e), e]));
  const be = new Map(b.edges.map((e) => [edgeId(e), e]));
  for (const [id] of ae) if (!be.has(id)) out.push({ kind: "remove_edge", edge: id });
  for (const [id, e] of be) {
    const o = ae.get(id);
    if (!o) { out.push({ kind: "add_edge", edge: e }); continue; }
    if (o.mode !== e.mode || trafficOf(o) !== trafficOf(e) || ratioOf(o) !== ratioOf(e))
      out.push({ kind: "set_edge", edge: id, mode: e.mode, traffic: trafficOf(e), ratio: ratioOf(e) });
  }
  const aw = a.workload as unknown as Record<string, unknown>, bw = b.workload as unknown as Record<string, unknown>;
  for (const k of WORKLOAD_KEYS) if (aw[k] !== bw[k] && bw[k] !== undefined) out.push({ kind: "set_workload", key: k, value: bw[k] as number });
  const ac = a.constraints as unknown as Record<string, unknown>, bc = b.constraints as unknown as Record<string, unknown>;
  for (const k of CONSTRAINT_KEYS) if ((ac[k] ?? null) !== (bc[k] ?? null)) out.push({ kind: "set_workload", key: k, value: (bc[k] ?? null) as number | null });
  return out;
}
