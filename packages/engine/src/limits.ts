// AWS limits (production profile): account quotas, payload sizes, database connections and network bandwidth. The
// chart gives these parts no limit, or a different one; AWS refuses or throttles the traffic above them.
import { AWS_LIMITS, ADVANCED, PRODUCTION, PRODUCTION_TYPES, QUOTAS, TIER_SPECS } from "@systemcraft/knowledge";
import type { Architecture, QuotaKey, ValidationIssue } from "@systemcraft/shared";
import { label, type NNode, type Prepared } from "./model";
import { loadTotal, maxConnections, networkUse, type Loads } from "./formulas";
import { ceilSafe, cmpStr, store } from "./util";

export interface RawLimit {
  id: string; nodeIds: string[]; label: string; used: number; limit: number; unit: string;
  formula: string; inputs: Record<string, number | string>; url: string; statement: string; sizeIndependent: boolean; quota?: QuotaKey;
}

/** a stream shard takes in 0.008 Gbps: two decimals of a Gbps would hide it */
const speed = (gbps: number) => (gbps < 0.1 ? `${fmt(store(gbps * 1000))} Mbps` : `${fmt(store(gbps, 4))} Gbps`);
const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });

/** `durationMs`: a node's own time plus everything it waits for; null when a part it waits for is saturated. */
export function awsLimits(arch: Architecture, p: Prepared, loadsOf: (id: string) => Loads, durationMs: (id: string) => number | null): RawLimit[] {
  const w = p.w;
  const out: RawLimit[] = [];
  const kb = w.payloadKb;
  const quotaUse = new Map<QuotaKey, { nodes: { id: string; used: number }[]; formula: string }>();
  const count = (key: QuotaKey, id: string, used: number, formula: string) => {
    const q = quotaUse.get(key) ?? { nodes: [], formula };
    q.nodes.push({ id, used });
    quotaUse.set(key, q);
  };
  /** functions running at once: Lambda counts the larger of requests × duration and requests ÷ 10 */
  const concurrency = (id: string): number | null => {
    const d = durationMs(id);
    const rps = loadTotal(loadsOf(id));
    return d === null ? null : Math.max((rps * d) / 1000, rps / AWS_LIMITS.requestsPerFunction);
  };

  for (const n of p.nodes) {
    const t = PRODUCTION_TYPES[n.type.id];
    const l = loadsOf(n.id);
    if (loadTotal(l) <= 0) continue;
    const reads = l.rs + l.rb, writes = l.ws + l.wb;
    if (t?.quota === "api_requests") count("api_requests", n.id, loadTotal(l), "requests a second at peak, all APIs together");
    if (t?.quota === "function_concurrency") { const c = concurrency(n.id); if (c !== null) count("function_concurrency", n.id, c, "larger of requests a second × duration and requests a second ÷ 10, all functions together"); }
    if (t?.quota === "table_units") {
      // per table, not per account: each table is its own entry
      const units = { table_read_units: reads * Math.max(1, ceilSafe(kb / ADVANCED.rruKB.value)), table_write_units: writes * Math.max(1, ceilSafe(kb / ADVANCED.wruKB.value)) } as const;
      for (const key of ["table_read_units", "table_write_units"] as const) if (units[key] > 0) out.push(quotaLimit(arch, key, `${n.id}.${key}`, [n], units[key], key === "table_read_units" ? "reads a second × payload in 4 KB units" : "writes a second × payload in 1 KB units"));
    }
    if (t?.payload && kb > 0) out.push({
      id: `${n.id}.payload`, nodeIds: [n.id], label: "Payload size", used: kb, limit: t.payload.maxKb, unit: "kb", formula: "average payload", inputs: { payload: kb }, url: t.payload.url, sizeIndependent: true,
      statement: `${label(n)} accepts payloads up to ${fmt(t.payload.maxKb)} KB, and the average here is ${fmt(kb)} KB.`,
    });
    const net = networkUse(n.type, n.tierId, n.replicas, l, n.hitPct, w, "production");
    if (net) out.push({
      id: `${n.id}.network`, nodeIds: [n.id], label: "Network bandwidth", used: net.gbps, limit: net.limit, unit: "gbps", formula: "larger of data sent and received at peak, per node", inputs: { payload: kb, replicas: n.replicas }, url: TIER_SPECS[n.tierId]?.url ?? AWS_LIMITS.networkUrl, sizeIndependent: false,
      statement: `Each replica of ${label(n)} moves ${speed(net.gbps)} at peak, and its size sustains ${speed(net.limit)}.`,
    });
    const accepts = maxConnections(n.type, n.tierId, n.config);
    if (accepts !== null) {
      const open = connectionsTo(p, n, loadsOf, concurrency);
      if (open.total > 0) out.push({
        id: `${n.id}.connections`, nodeIds: [n.id], label: "Database connections", used: open.total, limit: accepts, unit: "count", formula: "sum over the services that call it: replicas × connections each, or functions running at once", inputs: open.by, url: AWS_LIMITS.connections.url, sizeIndependent: false,
        statement: `${label(n)} gets ${fmt(open.total)} connections at peak, and its size accepts about ${fmt(accepts)}. A larger size or a connection pooler fixes it.`,
      });
    }
  }
  for (const [key, q] of quotaUse) {
    const nodes = [...q.nodes].sort((a, b) => b.used - a.used || cmpStr(a.id, b.id)).map((x) => p.byId.get(x.id)!);
    out.push(quotaLimit(arch, key, key, nodes, q.nodes.reduce((s, x) => s + x.used, 0), q.formula));
  }
  return out.sort((a, b) => b.used / b.limit - a.used / a.limit || cmpStr(a.id, b.id));
}

function quotaLimit(arch: Architecture, key: QuotaKey, id: string, nodes: NNode[], used: number, formula: string): RawLimit {
  const q = QUOTAS[key];
  const granted = arch.quotas?.[key];
  const limit = granted ?? q.limit;
  const what = q.label.charAt(0).toLowerCase() + q.label.slice(1);
  return {
    id, nodeIds: nodes.map((n) => n.id), label: q.label, used, limit, unit: q.unit, formula, inputs: { limit }, url: q.url, quota: key,
    // a function's running time depends on how fast the parts it waits for are, so on their sizes
    sizeIndependent: key !== "function_concurrency",
    statement: `${nodes.map(label).join(" and ")} ${nodes.length > 1 ? "need" : "needs"} ${fmt(store(used))} ${what.replace(/^aPI/, "API")} at peak, and ${granted === undefined ? "AWS allows" : "the quota you entered is"} ${fmt(limit)}${granted === undefined ? " until you ask for more" : ""}.`,
  };
}

/** Connections a database's callers open. A cache in between is called by the same services, so it is looked through. */
function connectionsTo(p: Prepared, db: NNode, loadsOf: (id: string) => Loads, concurrency: (id: string) => number | null): { total: number; by: Record<string, number> } {
  const by: Record<string, number> = {};
  const seen = new Set<string>([db.id]);
  const stack = [db.id];
  while (stack.length) for (const e of p.inc.get(stack.pop()!)!) {
    if (e.back || seen.has(e.from)) continue;
    seen.add(e.from);
    const n = p.byId.get(e.from)!;
    if (loadTotal(loadsOf(n.id)) <= 0) continue;
    const how = PRODUCTION_TYPES[n.type.id]?.connects;
    if (how === "pool") by[n.id] = n.replicas * (n.config.dbConnections ?? PRODUCTION.dbConnections.value);
    else if (how === "per_request") { const c = concurrency(n.id); if (c !== null) by[n.id] = Math.ceil(store(c)); }
    else if (n.type.trait === "read_absorber") stack.push(n.id);
  }
  return { total: Object.values(by).reduce((s, x) => s + x, 0), by };
}

/** Things AWS does that no check can decide from the design alone. */
export function awsWarnings(p: Prepared, loadsOf: (id: string) => Loads, scalesForPeak: (id: string) => boolean, servedPct: (id: string) => number): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const w = p.w;
  for (const n of p.nodes) {
    if (PRODUCTION_TYPES[n.type.id]?.quota !== "table_units") continue;
    const l = loadsOf(n.id);
    const reads = (l.rs + l.rb) * Math.max(1, ceilSafe(w.payloadKb / ADVANCED.rruKB.value));
    const writes = (l.ws + l.wb) * Math.max(1, ceilSafe(w.payloadKb / ADVANCED.wruKB.value));
    const { partition, newTable } = AWS_LIMITS;
    const share = Math.min(reads > 0 ? partition.read / reads : 1, writes > 0 ? partition.write / writes : 1);
    if (share < 1) out.push({ severity: "info", code: "HOT_KEY_LIMIT", nodeId: n.id, message: `${label(n)}: one key can take at most ${fmt(store(share * 100))}% of the peak traffic before AWS throttles it.`, fix: "Choose a key that spreads the traffic." });
    if (reads > newTable.read || writes > newTable.write) out.push({ severity: "warning", code: "NEW_TABLE_THROTTLES", nodeId: n.id, message: `${label(n)}: a new table takes ${fmt(newTable.read)} read and ${fmt(newTable.write)} write units a second, less than this peak.`, fix: "Warm the table up before launch." });
  }
  const hot = p.nodes.filter((n) => servedPct(n.id) > (n.config.observedLatency?.kneePct ?? PRODUCTION.kneePct.value));
  if (hot.length) out.push({ severity: "warning", code: "LATENCY_ABOVE_SAFE_LOAD", nodeId: hot[0].id, message: `${hot.map(label).join(", ")} ${hot.length > 1 ? "run" : "runs"} above ${hot.some((n) => n.config.observedLatency?.kneePct !== undefined) ? "the load where latency climbs" : `${PRODUCTION.kneePct.value}%`} at peak. Real latency there can be many times the figure shown.`, fix: "Set the target utilisation to 70%, or add capacity." });
  const slow = p.nodes.filter((n) => scalesForPeak(n.id));
  if (slow.length) out.push({ severity: "warning", code: "PEAK_BEFORE_SCALING", nodeId: slow[0].id, message: `The cost assumes ${slow.map(label).join(", ")} ${slow.length > 1 ? "are" : "is"} already scaled up when a peak starts. Automatic scaling takes minutes, and until then the smaller size serves the peak.`, fix: "Scale up on a schedule before the peak, or bill peak capacity all month." });
  return out;
}
