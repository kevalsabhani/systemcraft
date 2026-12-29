// The rules a person may set on a part (strong consistency, little work to run, keep it …): what a design does against
// them, and which changes would break them.
import type { Architecture, Mutation, QualConstraint } from "@systemcraft/shared";
import { getType, insertType } from "@systemcraft/knowledge";
import { applyAll } from "./mutations";

/** Constraints as a person would say them. */
export const CONSTRAINT_WORDS: Record<QualConstraint["kind"], string> = {
  require_strong_consistency: "strong consistency", require_sync_response: "an answer only once the work is done", avoid_cold_start: "no cold starts",
  avoid_high_lock_in: "no strong tie to one vendor", limit_ops_effort: "little work to run", keep_component: "keep this component",
};

/** Sync-path edges from an entry point to node x (for require_sync_response). */
export function syncPathEdges(arch: Architecture, x: string): Set<string> {
  const sync = arch.edges.filter((e) => e.mode === "sync");
  const canReach = new Set<string>([x]);
  let grew = true;
  while (grew) { grew = false; for (const e of sync) if (canReach.has(e.to) && !canReach.has(e.from)) { canReach.add(e.from); grew = true; } }
  return new Set(sync.filter((e) => canReach.has(e.to)).map((e) => `${e.from}~${e.to}`));
}

/** Every part that a part's work comes through, nearest first. */
function upstream(arch: Architecture, id: string): Architecture["nodes"] {
  const seen = new Set<string>([id]), queue = [id], out: Architecture["nodes"] = [];
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) for (const e of arch.edges) if (e.to === at && !seen.has(e.from)) {
    seen.add(e.from); queue.push(e.from);
    const n = arch.nodes.find((x) => x.id === e.from);
    if (n) out.push(n);
  }
  return out;
}

/** What a design already does against a constraint, in words, or null. */
export function violates(arch: Architecture, c: QualConstraint): string | null {
  const n = arch.nodes.find((x) => x.id === c.node), t = n && getType(n.type);
  if (!n || !t) return null;
  const name = (x: Architecture["nodes"][number]) => x.label || x.id;
  const before = arch.edges.filter((e) => e.to === c.node).map((e) => arch.nodes.find((x) => x.id === e.from)).filter((x) => x !== undefined);
  const next = [...before, ...arch.edges.filter((e) => e.from === c.node).map((e) => arch.nodes.find((x) => x.id === e.to)).filter((x) => x !== undefined)];
  switch (c.kind) {
    case "require_strong_consistency": {
      if (t.attributes.consistency !== "strong" && t.attributes.consistency !== "not_applicable") return `${name(n)} is a ${t.label}, which is not strongly consistent`;
      // a second copy that is there to survive the loss of the first can stand by: one is known to carry the load alone
      const spare = n.tier.replicas - (arch.constraints?.requireN1 ? 2 : 1);
      if (t.replica && spare > 0) return `${name(n)} needs ${n.tier.replicas - 1} read ${n.tier.replicas > 2 ? "replicas" : "replica"} to carry the load, and a replica can answer with old data`;
      const cache = before.find((x) => getType(x.type)?.trait === "read_absorber") ?? arch.nodes.find((x) => getType(x.type)?.trait === "read_absorber" && x.config?.fronts === c.node && arch.edges.some((e) => e.to === x.id));
      return cache ? `${name(cache)} answers reads for ${name(n)}, and may answer with old data` : null;
    }
    case "avoid_cold_start": return t.attributes.cold_start === "possible" ? `${name(n)} is a ${t.label}, which can start cold` : null;
    case "avoid_high_lock_in": {
      if (t.attributes.vendor_lock_in === "high") return `${name(n)} is a ${t.label}, which ties the design to one vendor`;
      const q = next.find((x) => getType(x.type)?.trait === "buffer" && getType(x.type)!.attributes.vendor_lock_in === "high");
      return q ? `${name(q)}, next to ${name(n)}, ties the design to one vendor` : null;
    }
    case "limit_ops_effort": {
      if (t.attributes.ops_effort === "high") return `${name(n)} is a ${t.label}, which takes a lot of work to run`;
      // a broker two steps ahead is as much work as one right in front
      const x = upstream(arch, c.node).find((y) => ["buffer", "read_absorber"].includes(getType(y.type)?.trait ?? "") && getType(y.type)!.attributes.ops_effort === "high");
      return x ? `${name(x)}, ahead of ${name(n)}, takes a lot of work to run` : null;
    }
    default: return null;
  }
}

/** The constraint a mutation breaks, or null: by what it does, and by the design it leaves (a queue is allowed ahead of
 *  a part, and swapping that queue for a broker afterwards may not be). */
export function breaksConstraint(arch: Architecture, m: Mutation, cs: QualConstraint[]): QualConstraint | null {
  const direct = breaksDirectly(arch, m, cs);
  if (direct || !cs.length) return direct;
  const ap = applyAll(arch, [m]);
  return ap.ok ? cs.find((c) => !violates(arch, c) && violates(ap.arch, c)) ?? null : null;
}

/** The constraint a mutation breaks by what it does, or null. */
function breaksDirectly(arch: Architecture, m: Mutation, cs: QualConstraint[]): QualConstraint | null {
  for (const c of cs) {
    const to = m.kind === "swap_type" ? getType(m.toType) : undefined;
    const qEdge = m.kind === "insert_queue" ? m.edge.split("~") : null;
    switch (c.kind) {
      case "require_strong_consistency":
        if (m.kind === "swap_type" && m.node === c.node && to && to.attributes.consistency !== "strong") return c;
        if (m.kind === "insert_cache" && m.before === c.node) return c;
        // a queue anywhere ahead of the store answers the caller before the write is stored
        if (qEdge && syncPathEdges(arch, c.node).has(qEdge.join("~"))) return c;
        break;
      case "require_sync_response":
        if (m.kind === "insert_queue" && syncPathEdges(arch, c.node).has(m.edge)) return c;
        break;
      case "avoid_cold_start":
        if (m.kind === "swap_type" && m.node === c.node && to?.attributes.cold_start === "possible") return c;
        break;
      case "avoid_high_lock_in":
        if (m.kind === "swap_type" && m.node === c.node && to?.attributes.vendor_lock_in === "high") return c;
        if (qEdge && (qEdge[0] === c.node || qEdge[1] === c.node) && insertType("queue").attributes.vendor_lock_in === "high") return c;
        break;
      case "limit_ops_effort":
        if (m.kind === "swap_type" && m.node === c.node && to?.attributes.ops_effort === "high") return c;
        // the same for a part put in front of it
        if (m.kind === "insert_cache" && m.before === c.node && insertType("cache").attributes.ops_effort === "high") return c;
        if (qEdge && qEdge[1] === c.node && insertType("queue").attributes.ops_effort === "high") return c;
        break;
      case "keep_component":
        if ((m.kind === "swap_type" || m.kind === "bypass_node") && m.node === c.node) return c;
        break;
    }
  }
  return null;
}
