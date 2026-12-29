// The format of a design file. Files live for years, so a design says which format it was written in, and a reader says in
// plain words when the file is newer than it, or holds something it does not know.
import type { ArchEdge, ArchNode, Architecture, Constraints, LineItem, NodeConfig, Workload } from "@systemcraft/shared";

/** Goes up only when an older version of SystemCraft would misread a new file. A new optional setting does not need it: an
 *  older version names the setting it does not know. */
export const SCHEMA_VERSION = 1;

// every key of the type, or the build fails
type Keys<T> = { [K in keyof Required<T>]: true };
const DESIGN: Keys<Architecture> = {
  schemaVersion: true, id: true, name: true, version: true, nodes: true, edges: true, lineItems: true, workload: true, constraints: true, profile: true,
  priceBookVersion: true, capacityModelVersion: true, multiTenant: true, priceDate: true, quotas: true,
};
const NODE: Keys<ArchNode> = { id: true, type: true, label: true, tier: true, commitment: true, entryShare: true, actual: true, config: true, position: true };
const CONFIG: Keys<NodeConfig> = {
  cacheHitRatio: true, fronts: true, workingSetGB: true, storageGb: true, consumerRatePerReplica: true, capacityRpsPerReplica: true, baseLatencyMs: true, azCount: true,
  multiAZ: true, cs2: true, perTenantRateLimit: true, capacityScale: true, hasDLQ: true, measured: true, work: true, observedLatency: true, dbConnections: true, pooler: true,
  units: true, readReplicas: true,
};
const EDGE: Keys<ArchEdge> = { id: true, from: true, to: true, mode: true, traffic: true, ratio: true, locality: true, retryRate: true, ops: true, fanout: true, weight: true, callsPerRequest: true };
const WORKLOAD: Keys<Workload> = {
  rps: true, readRatio: true, avgPayloadKB: true, peakMultiplier: true, peakDurationMin: true, peaksPerMonth: true, completionWindowMin: true, peakProvisioning: true,
  includeTransferOut: true, logKbPerRequest: true, peakHoursPerDay: true,
};
const CONSTRAINTS: Keys<Constraints> = { budgetMonthlyUSD: true, maxLatencyMs: true, latencyStat: true, maxUtilisation: true, requireN1: true };
const LINE_ITEM: Keys<LineItem> = { priceId: true, quantity: true, note: true };
const TIER: Keys<ArchNode["tier"]> = { instanceSize: true, replicas: true };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const short = (k: string) => (k.length > 40 ? `${k.slice(0, 40)}…` : k);

/** Why a design cannot be read here, or null: it was written in a format after ours. A version that is not a whole number
 *  comes from another tool and says nothing. */
export function newerFormat(design: unknown): string | null {
  const v = isObj(design) ? design.schemaVersion : undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v <= SCHEMA_VERSION) return null;
  return `This design was saved by a newer version of SystemCraft (format ${v}; this version reads up to format ${SCHEMA_VERSION}). Open it in that version, or update this one.`;
}

/** The settings of a design that this version does not know, each with where it stands: "db1.config.colour". */
export function unknownSettings(design: unknown): string[] {
  if (!isObj(design)) return [];
  const out: string[] = [];
  const look = (x: unknown, known: Record<string, true>, at: string) => { if (isObj(x)) for (const k of Object.keys(x)) if (!Object.hasOwn(known, k) && x[k] !== undefined) out.push(`${at}${short(k)}`); };
  look(design, DESIGN, ""); look(design.workload, WORKLOAD, "workload."); look(design.constraints, CONSTRAINTS, "constraints.");
  for (const n of Array.isArray(design.nodes) ? design.nodes : []) if (isObj(n)) { const at = `${short(String(n.id))}.`; look(n, NODE, at); look(n.tier, TIER, `${at}tier.`); look(n.config, CONFIG, `${at}config.`); }
  for (const e of Array.isArray(design.edges) ? design.edges : []) if (isObj(e)) look(e, EDGE, `${short(String(e.from))}→${short(String(e.to))}.`);
  for (const [i, l] of (Array.isArray(design.lineItems) ? design.lineItems : []).entries()) look(l, LINE_ITEM, `lineItems[${i}].`);
  return out;
}

/** A design as it is written to a file, a link or a database. */
export const stamped = <T extends Architecture>(a: T): T => ({ ...a, schemaVersion: SCHEMA_VERSION });
