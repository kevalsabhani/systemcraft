// Steps 1 and 2 of the engine: validate and normalise the input, then prepare the graph.
// Older (v1) designs load through the legacy mapping here; nothing else in the engine knows about them.
import type { Architecture, ArchNode, ArchEdge, ValidationIssue, Traffic, EdgeMode, Locality, LatencyStat, PeakProvisioning } from "@systemcraft/shared";
import { getType, getPrice, priceFor, AWS_CHECKED_ON, LINE_ITEM_HINTS, PRICE_ENDS, PRODUCTION_TYPES, plainDate, EXTRA_COMPONENT_ROWS, BASE_PRICE_BOOK, WORKLOAD_DEFAULTS, PRODUCTION, QUOTAS, SHARES_WORK, type ComponentType, type PriceRow, newerFormat, unknownSettings } from "@systemcraft/knowledge";
import { cmpStr, edgeId } from "./util";

/** Tier names (sql_small, apigw_http …) map to chart row ids (sql.small, apigw.tier1 …). */
export const TIER_ALIASES: Record<string, string> = {
  apigw_http: "apigw.tier1", nosql: "nosql.read", objectstore: "objectstore", queue: "queue", function: "function",
};

/** Display name of a tier (sql.small → sql_small, vm.t4g.micro → vm_t4g_micro). */
export function tierName(rowId: string): string {
  const back = Object.entries(TIER_ALIASES).find(([, v]) => v === rowId && v !== rowId);
  return back ? back[0] : rowId.replace(/\./g, "_");
}

// Reverse of tierName over every chart row, so names with more than one dot (vm.t4g.micro) map back exactly.
// The first row with a name wins, so the pairs go in from last to first.
const NAME_TO_ROW: ReadonlyMap<string, string> = new Map([...BASE_PRICE_BOOK.rows, ...EXTRA_COMPONENT_ROWS].reverse().map((r) => [tierName(r.id), r.id]));

export function resolveTier(t: string): string {
  if (TIER_ALIASES[t]) return TIER_ALIASES[t];
  if (getPrice(t)) return t;
  return NAME_TO_ROW.get(t) ?? t;
}

/** Largest nesting depth accepted inside a node's config (deeper input is refused, not recursed into). */
export const MAX_CONFIG_DEPTH = 8;
const MAX_LINE_ITEM_QUANTITY = 1_000_000_000;
/** a budget in dollars or a limit in milliseconds: far beyond any real one, and small enough for exact sums */
const MAX_LIMIT = 1_000_000_000;
/** no rate, capacity or time a person enters is smaller than this; below it, dividing by one gives no usable figure */
const MIN_RATE = 0.000001;
const MAX_ZONES = 6; // the most any AWS region has
function depthOf(v: unknown, limit: number, d = 0): number {
  if (v === null || typeof v !== "object" || d > limit) return d;
  let m = d;
  for (const x of Object.values(v as Record<string, unknown>)) { m = Math.max(m, depthOf(x, limit, d + 1)); if (m > limit) break; }
  return m;
}

export interface NWorkload {
  /** which figure of the worst path the latency limit is compared with */
  latencyStat: LatencyStat;
  rps: number;
  m: number;
  /** read percent */
  r: number;
  payloadKb: number;
  peakDurationMin: number;
  peaksPerMonth: number;
  completionWindowMin: number;
  prov: PeakProvisioning;
  transfer: boolean;
  /** production profile only */
  logKb?: number;
  /** production: the day whose way of billing counts, when the design names one (pricingRules) */
  priceDate?: string;
  /** target utilisation, percent */
  t: number;
  ucap: number;
  budget: number | null;
  maxLatency: number | null;
  requireN1: boolean;
  /** peak rate */
  peak: number;
  /** one peak's length, seconds */
  T: number;
  Hp: number;
  Hn: number;
  /** Hn + m × Hp: the month's hours, weighted by rate */
  hourFactor: number;
}

export interface NNode {
  id: string;
  type: ComponentType;
  label: string;
  tierId: string;
  row: PriceRow;
  replicas: number;
  config: ArchNode["config"];
  commitment: ArchNode["commitment"];
  entryShare?: number;
  /** cache hit ratio, percent */
  hitPct: number;
  storageGb: number;
  defaulted: string[];
}

export interface NEdge {
  id: string;
  from: string;
  to: string;
  mode: EdgeMode;
  traffic: Traffic;
  ratio: number;
  /** "spread": not set in the production profile, so part of its calls cross zones */
  locality: Locality | "spread";
  retryRate: number;
  back: boolean;
}

export interface Prepared {
  issues: ValidationIssue[];
  hasError: boolean;
  empty: boolean;
  w: NWorkload;
  nodes: NNode[];
  edges: NEdge[];
  byId: Map<string, NNode>;
  out: Map<string, NEdge[]>;
  inc: Map<string, NEdge[]>;
  entries: string[];
  reached: Set<string>;
  /** reached nodes, senders before receivers, smallest ID first */
  order: string[];
  disconnected: Set<string>;
}

const PROFILES = ["standard", "advanced", "production"] as const;
const LOCALITIES = ["same_az", "cross_az", "internet"] as const;
const COMMITMENTS = ["on_demand", "ri_1y", "sp_3y", "spot"] as const;
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const FLAGS = ["multiAZ", "pooler", "perTenantRateLimit", "hasDLQ"] as const;
const num = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const MAX_RPS = 1_000_000;
export const MAX_PEAK_MULTIPLIER = 1000;
export const MAX_NODES = 200;
export const MAX_EDGES = 400;
export const MAX_RETRY_RATE = 10;
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** What a person calls each workload setting; an error names it so, with the field after it for whoever edits the file. */
const WORKLOAD_WORDS: Record<string, string> = {
  rps: "Requests a second", readRatio: "The share of reads", avgPayloadKB: "The average payload", peakMultiplier: "The peak multiplier",
  peakDurationMin: "The length of a peak", peaksPerMonth: "The number of peaks a month", completionWindowMin: "The time to clear a backlog",
  peakProvisioning: "The billing of peak replicas", logKbPerRequest: "The logs per request", quotas: "The AWS limits",
  maxUtilisation: "The highest load allowed on a component", budgetMonthlyUSD: "The budget", maxLatencyMs: "The latency limit", latencyStat: "The latency measure",
};

/** a real day in ISO form */
const isDay = (x: unknown): x is string => typeof x === "string" && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(x);

export function normaliseWorkload(arch: Architecture, issues: ValidationIssue[]): NWorkload {
  const production = arch.profile === "production";
  const src = arch.workload ?? ({} as Architecture["workload"]);
  const c = arch.constraints ?? ({ budgetMonthlyUSD: null, maxLatencyMs: null } as Architecture["constraints"]);
  const bad = (field: string, why: string) => issues.push({ severity: "error", code: "INVALID_WORKLOAD", message: `${WORKLOAD_WORDS[field] ?? field} (${field}) ${why}.`, fix: "Change it to a value in that range." });
  // ranges follow the workload table
  const rps = src.rps ?? WORKLOAD_DEFAULTS.rps;
  if (!num(rps) || rps < 0 || rps > MAX_RPS) bad("rps", "must be from 0 to 1,000,000");
  if (src.rps === undefined || src.rps === null) issues.push({ severity: "warning", code: "MISSING_SETTING_DEFAULTED", message: `No request rate is set; the default ${WORKLOAD_DEFAULTS.rps} requests a second is used.`, fix: "Set the normal rate (rps) in the workload." });
  const rr = src.readRatio ?? WORKLOAD_DEFAULTS.readRatio;
  if (!num(rr) || rr < 0 || rr > 1) bad("readRatio", "must be from 0 to 1");
  const p = src.avgPayloadKB ?? WORKLOAD_DEFAULTS.avgPayloadKB;
  if (!num(p) || p < 0.01 || p > 100_000) bad("avgPayloadKB", "must be from 0.01 to 100,000 KB");
  const m = src.peakMultiplier ?? WORKLOAD_DEFAULTS.peakMultiplier;
  if (!num(m) || m < 1 || m > MAX_PEAK_MULTIPLIER) bad("peakMultiplier", "must be from 1 to 1,000");
  // v1 legacy: peakHoursPerDay → 30 peaks a month of that length
  let dur = src.peakDurationMin;
  let peaks = src.peaksPerMonth;
  if (src.peakHoursPerDay !== undefined && dur === undefined && peaks === undefined) {
    dur = src.peakHoursPerDay * 60;
    peaks = 30;
  }
  dur = dur ?? WORKLOAD_DEFAULTS.peakDurationMin;
  peaks = peaks ?? WORKLOAD_DEFAULTS.peaksPerMonth;
  if (!num(dur) || dur < 1 || dur > 43_800) bad("peakDurationMin", "must be from 1 to 43,800 minutes (one month)");
  if (!num(peaks) || !Number.isInteger(peaks) || peaks < 0 || peaks > 1000) bad("peaksPerMonth", "must be a whole number from 0 to 1,000");
  const win = src.completionWindowMin ?? WORKLOAD_DEFAULTS.completionWindowMin;
  if (!num(win) || win < 1 || win > 100_000) bad("completionWindowMin", "must be from 1 to 100,000 minutes");
  const prov = src.peakProvisioning ?? WORKLOAD_DEFAULTS.peakProvisioning;
  if (prov !== "during_peak" && prov !== "always") bad("peakProvisioning", "must be during_peak or always");
  const logKb = src.logKbPerRequest ?? PRODUCTION.logKbPerRequest.value;
  if (production) {
    if (!num(logKb) || logKb < 0 || logKb > 1000) bad("logKbPerRequest", "must be from 0 to 1,000 KB");
    else if (src.logKbPerRequest === undefined) issues.push({ severity: "info", code: "LOG_VOLUME_ASSUMED", message: `No log volume is set, so ${logKb} KB per request and service is assumed.`, fix: "Set the KB logged per request in the workload." });
  }
  if (production && arch.priceDate !== undefined && !isDay(arch.priceDate)) bad("priceDate", "must be a day such as 2027-02-01");
  if (production && arch.quotas !== undefined) {
    if (!isObj(arch.quotas)) bad("quotas", "must be an object");
    else for (const [k, v] of Object.entries(arch.quotas)) if (!(k in QUOTAS)) bad(`quotas.${k}`, "is not a quota"); else if (!num(v) || v <= 0) bad(`quotas.${k}`, "must be above 0");
  }
  const tFrac = c.maxUtilisation ?? (production ? PRODUCTION.targetUtilisation.value : 0.95);
  if (!num(tFrac) || tFrac < 0.1 || tFrac > 1) bad("maxUtilisation", "must be from 0.1 to 1 (0.95 or 0.70 in the interface)");
  const budget = c.budgetMonthlyUSD === undefined ? null : c.budgetMonthlyUSD;
  if (budget !== null && (!num(budget) || budget < 0 || budget > MAX_LIMIT)) bad("budgetMonthlyUSD", "must be from 0 to 1,000,000,000, or null for no budget");
  const maxLat = c.maxLatencyMs === undefined ? null : c.maxLatencyMs;
  if (maxLat !== null && (!num(maxLat) || maxLat <= 0 || maxLat > MAX_LIMIT)) bad("maxLatencyMs", "must be above 0 and at most 1,000,000,000, or null for no limit");

  const stat = c.latencyStat ?? "mean";
  if (stat !== "mean" && stat !== "p95" && stat !== "p99") bad("latencyStat", "must be mean, p95 or p99");

  for (const [name, x] of [["includeTransferOut", src.includeTransferOut], ["requireN1", c.requireN1]] as const)
    if (x !== undefined && x !== null && typeof x !== "boolean") bad(name, "must be true or false");
  const r = Math.round(((num(rr) ? rr : 0.8) * 100) * 1e9) / 1e9;
  const mm = num(m) ? m : 1;
  const t = Math.round((num(tFrac) ? tFrac : 0.95) * 100 * 1e9) / 1e9;
  const dd = num(dur) ? dur : 60;
  const pk = num(peaks) ? peaks : 4;
  if (mm > 1 && num(dur) && num(peaks) && (pk * dd) / 60 > 730)
    issues.push({ severity: "warning", code: "PEAKS_OVERLAP", message: `${pk} peaks of ${dd} minutes add up to more than the 730 hours in a month, so the design is counted as at peak all month.`, fix: "Lower the number of peaks or their length." });
  const Hp = mm > 1 ? Math.min(730, (pk * dd) / 60) : 0;
  const Hn = 730 - Hp;
  return {
    rps: num(rps) ? rps : 0, m: mm, r, payloadKb: num(p) ? p : 2, peakDurationMin: dd, peaksPerMonth: pk,
    completionWindowMin: num(win) ? win : 60, prov: prov === "always" ? "always" : "during_peak", transfer: src.includeTransferOut ?? production, ...(production ? { ...(isDay(arch.priceDate) ? { priceDate: arch.priceDate } : {}), logKb: num(logKb) ? logKb : PRODUCTION.logKbPerRequest.value } : {}),
    t, ucap: t / 100, budget: budget === null || !num(budget) ? null : budget, maxLatency: maxLat === null || !num(maxLat) ? null : maxLat,
    latencyStat: stat === "p95" || stat === "p99" ? stat : "mean",
    requireN1: !!c.requireN1, peak: (num(rps) ? rps : 0) * mm, T: dd * 60, Hp, Hn, hourFactor: Hn + mm * Hp,
  };
}

function legacyEdge(e: ArchEdge, splitShare: number): { traffic: Traffic; ratio: number } {
  const traffic: Traffic = e.traffic ?? (e.ops === "read" ? "read" : e.ops === "write" ? "write" : "both");
  let ratio = e.ratio;
  if (ratio === undefined) ratio = (e.callsPerRequest ?? 1) * splitShare;
  return { traffic, ratio };
}

/** Billed quantities: only the ones this component has, each a number from 0 up. */
/** Problems of a small object of numbers in a setting. */
function figures(x: unknown, name: string, keys: string[], min: number, max: number): string[] {
  if (x === undefined) return [];
  if (!isObj(x)) return [`${name} must be an object of numbers`];
  return keys.filter((k) => x[k] !== undefined && (!num(x[k]) || (x[k] as number) < min || (x[k] as number) > max)).map((k) => `${name}.${k} must be from ${min} to ${max.toLocaleString("en-US")}`);
}

function unitProblems(type: ComponentType, units: unknown): string[] {
  if (!isObj(units)) return ["units must be an object"];
  const known = [...type.pricing, ...(PRODUCTION_TYPES[type.id]?.repriced?.pricing ?? [])].flatMap((r) => ("setting" in r ? [r.setting.key] : []));
  return Object.entries(units).filter(([k, v]) => !known.includes(k) || !num(v) || v < 0 || v > 1e9)
    .map(([k]) => (known.includes(k) ? `${k} must be from 0 to 1,000,000,000` : `${k} is not a quantity of ${type.label}`));
}

/** In a design where every part has a connection coming in: the one that closes a loop, walking from a balancer or
 *  gateway, or else from the first part. */
function closingEdge(nodes: NNode[], out: Map<string, NEdge[]>): NEdge | null {
  // a store answers requests and sends none on: an arrow leaving one is the answer
  const answer = nodes.filter((n) => n.type.trait === "sink").flatMap((n) => out.get(n.id)!)[0];
  if (answer) return answer;
  const start = nodes.find((n) => SHARES_WORK.has(n.type.id) && out.get(n.id)!.length) ?? nodes.find((n) => out.get(n.id)!.length);
  if (!start) return null;
  const seen = new Set<string>([start.id]), queue = [start.id];
  let other: NEdge | null = null;
  while (queue.length) for (const e of out.get(queue.shift()!)!) {
    if (e.to === start.id) return e;
    if (seen.has(e.to)) other ??= e; else { seen.add(e.to); queue.push(e.to); }
  }
  return other;
}

/** What runs in reality and is not in the figures, for a part drawn as something smaller; null when nothing is missing. */
function notCounted(n: ArchNode, replicas: number): string | null {
  const real: unknown = n.actual;
  if (!isObj(real) || !isObj(real.as) || real.as.instanceSize !== n.tier?.instanceSize) return null;
  if (typeof real.size === "string" && /^[\w. -]{1,60}$/.test(real.size)) return `runs on ${real.size}, which has no price here, and is counted as ${n.tier.instanceSize}`;
  if (num(real.copies) && real.copies > replicas && real.as.replicas === replicas) return `runs ${real.copies.toLocaleString("en-US")} replicas, of which only ${replicas} ${replicas === 1 ? "is" : "are"} counted`;
  return null;
}

/** Steps 1 and 2: validate, normalise and prepare the graph. Pure. */
export function prepare(arch: Architecture): Prepared {
  const issues: ValidationIssue[] = [];
  const err = (code: string, message: string, extra: Partial<ValidationIssue> = {}) => issues.push({ severity: "error", code, message, ...extra });
  const nodesIn: unknown[] = Array.isArray(arch.nodes) ? arch.nodes : [];
  const edgesIn: unknown[] = Array.isArray(arch.edges) ? arch.edges : [];
  const emptyW = (): NWorkload => normaliseWorkload({ ...arch, workload: {} as Architecture["workload"], constraints: { budgetMonthlyUSD: null, maxLatencyMs: null } }, []);
  const bail = (): Prepared => ({ issues, hasError: true, empty: false, w: emptyW(), nodes: [], edges: [], byId: new Map(), out: new Map(), inc: new Map(), entries: [], reached: new Set(), order: [], disconnected: new Set() });

  const newer = newerFormat(arch);
  if (newer) { err("NEWER_DESIGN", newer); return bail(); }
  // structure first: a design over the limits, or with nodes or edges that are not objects, is refused before any work
  if (!Array.isArray(arch.nodes)) err("INVALID_STRUCTURE", "'nodes' must be a list.");
  if (arch.edges !== undefined && !Array.isArray(arch.edges)) err("INVALID_STRUCTURE", "'edges' must be a list.");
  if (nodesIn.length > MAX_NODES) err("DESIGN_TOO_LARGE", `The design has ${nodesIn.length} nodes; the limit is ${MAX_NODES}.`);
  if (edgesIn.length > MAX_EDGES) err("DESIGN_TOO_LARGE", `The design has ${edgesIn.length} edges; the limit is ${MAX_EDGES}.`);
  const badNode = nodesIn.findIndex((n) => !isObj(n));
  if (badNode >= 0) err("INVALID_STRUCTURE", `Node #${badNode + 1} is not an object.`);
  const badEdge = edgesIn.findIndex((e) => !isObj(e));
  if (badEdge >= 0) err("INVALID_STRUCTURE", `Edge #${badEdge + 1} is not an object.`);
  // cost-only line items: a missing or text quantity used to throw, and a negative one lowered the bill
  const items: unknown = arch.lineItems;
  if (items !== undefined && items !== null && !Array.isArray(items)) err("INVALID_STRUCTURE", "'lineItems' must be a list.");
  else for (const [i, li] of ((items ?? []) as unknown[]).entries()) {
    if (!isObj(li) || typeof li.priceId !== "string") err("INVALID_SETTING", `Line item #${i + 1} must be an object with a priceId.`);
    else if (!num(li.quantity) || li.quantity < 0 || li.quantity > MAX_LINE_ITEM_QUANTITY) err("INVALID_SETTING", `Line item #${i + 1} (${li.priceId}): quantity must be a number from 0 to ${MAX_LINE_ITEM_QUANTITY.toLocaleString("en-US")}.`);
    else if (!getPrice(li.priceId) && !priceFor(li.priceId, "production")) err("UNKNOWN_LINE_ITEM", `Line item #${i + 1}: ${li.priceId} is not in the price chart, so its cost would be missing from the total.`, { fix: "Remove it, or use a price id from the chart." });
  }
  // a value outside its list used to be read as the standard one, without a word
  if (arch.profile !== undefined && arch.profile !== null && !(PROFILES as readonly unknown[]).includes(arch.profile)) err("INVALID_SETTING", `Profile must be ${PROFILES.join(", ")}.`);
  if (issues.length) return bail();

  const rawNodes = [...(nodesIn as ArchNode[])].sort((a, b) => cmpStr(String(a.id), String(b.id)));
  // an empty design is checked first (FEASIBLE at no cost), before the workload is validated
  const unknown = unknownSettings(arch);
  if (unknown.length) issues.push({ severity: "warning", code: "UNKNOWN_SETTING", message: `This version does not know ${unknown.length === 1 ? "a setting" : `${unknown.length} settings`} of the design, so ${unknown.length === 1 ? "it changes" : "they change"} nothing here: ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? " and more" : ""}.`, fix: "Check the spelling, or open the design in the version that wrote it." });
  const w = normaliseWorkload(arch, rawNodes.length === 0 ? [] : issues), priceDate = w.priceDate ?? AWS_CHECKED_ON;
  if (arch.profile === "production") for (const [i, li] of (arch.lineItems ?? []).entries()) {
    const end = PRICE_ENDS[li.priceId];
    if (end && li.quantity > 0 && priceDate >= end.on) issues.push({ severity: "warning", code: "PRICE_ENDED", message: `Line item #${i + 1}: AWS no longer charges for ${LINE_ITEM_HINTS[li.priceId] ?? li.priceId} since ${plainDate(end.on)}, so the total is too high.`, fix: `Remove it, and add ${end.instead} for the ${LINE_ITEM_HINTS[end.instead]}.` });
  }
  const nodes: NNode[] = [];
  const byId = new Map<string, NNode>();
  const rawIds = new Set(rawNodes.map((n) => n.id));
  const profile = arch.profile ?? "standard";

  for (const n of rawNodes) {
    if (!ID_RE.test(n.id ?? "")) { err("INVALID_ID", `Component id '${n.id}' is not a valid id (a letter, then letters, digits, _ or -).`, { nodeId: n.id }); continue; }
    if (byId.has(n.id)) { err("DUPLICATE_ID", `Duplicate component id '${n.id}'.`, { nodeId: n.id }); continue; }
    const type = getType(n.type);
    if (!type) { err("UNKNOWN_TYPE", `${nodeName(n)}: unknown component type '${n.type}'.`, { nodeId: n.id }); continue; }
    if (type.tiers.length > 1 && (n.tier?.instanceSize === undefined || n.tier.instanceSize === null)) issues.push({ severity: "warning", code: "MISSING_SETTING_DEFAULTED", message: `${nodeName(n)}: no size set; the default ${type.defaultTier} is used.`, nodeId: n.id, fix: "Choose a size." });
    const tierId = resolveTier(n.tier?.instanceSize ?? type.defaultTier);
    const row = priceFor(tierId, profile);
    if (!row || !type.tiers.includes(tierId)) { err("UNKNOWN_TIER", `${nodeName(n)}: tier '${typeof n.tier?.instanceSize === "object" ? "(not a name)" : n.tier?.instanceSize}' is not a tier of ${type.label} (${type.tiers.join(", ")}).`, { nodeId: n.id }); continue; }
    if (n.config !== undefined && !isObj(n.config)) { err("INVALID_SETTING", `${nodeName(n)}: config must be an object.`, { nodeId: n.id }); continue; }
    if (depthOf(n.config, MAX_CONFIG_DEPTH) > MAX_CONFIG_DEPTH) { err("INVALID_SETTING", `${nodeName(n)}: config is nested more than ${MAX_CONFIG_DEPTH} levels deep.`, { nodeId: n.id }); continue; }
    const cfg = { ...(n.config ?? {}) };
    // user-entered rates and latencies: finite, rates above 0 (a zero or negative capacity would give NaN or a
    // negative utilisation), latency and variability at 0 or above
    const positive = ["capacityRpsPerReplica", "consumerRatePerReplica", "capacityScale"] as const;
    const nonNeg = ["baseLatencyMs", "cs2"] as const;
    const m = cfg.measured as { rps?: unknown; tier?: unknown } | undefined;
    const measuredBad = profile === "production" && m !== undefined && (!isObj(m) || !num(m.rps) || m.rps < MIN_RATE || m.rps > MAX_LIMIT || typeof m.tier !== "string" || !type.tiers.includes(m.tier) || !getPrice(m.tier)?.capacityRps);
    const cpuMs = (cfg.work as { cpuMs?: unknown } | undefined)?.cpuMs, zones: unknown = cfg.azCount;
    const badCfg = [...(measuredBad ? ["the measured capacity needs a rate from 0.000001 to 1,000,000,000 and a size of this component"] : []),
      ...(cfg.dbConnections !== undefined && (!num(cfg.dbConnections) || cfg.dbConnections < 0 || cfg.dbConnections > 10_000) ? ["dbConnections must be from 0 to 10,000"] : []),
      ...(cfg.units !== undefined ? unitProblems(type, cfg.units) : []),
      ...figures(cfg.work, "work", ["reads", "writes", "cpuMs"], 0, 1e6),
      ...figures(cfg.observedLatency, "observedLatency", ["p95", "p99"], 1, 1000),
      ...figures((cfg.observedLatency as { kneePct?: unknown } | undefined)?.kneePct === undefined ? undefined : { kneePct: (cfg.observedLatency as { kneePct?: unknown }).kneePct }, "observedLatency", ["kneePct"], 5, 99),
      ...(num(cpuMs) && cpuMs > 0 && cpuMs < MIN_RATE ? ["work.cpuMs must be 0, or from 0.000001"] : []),
      ...(zones !== undefined && !(num(zones) && Number.isInteger(zones) && zones >= 1 && zones <= MAX_ZONES) ? [`azCount must be a whole number from 1 to ${MAX_ZONES}`] : []),
      ...(cfg.fronts !== undefined && cfg.fronts !== null && (typeof cfg.fronts !== "string" || cfg.fronts === n.id) ? ["fronts must be the id of another component, the one whose reads this cache answers"] : []),
      ...(type.replica && cfg.readReplicas !== undefined && !(num(cfg.readReplicas) && Number.isInteger(cfg.readReplicas) && cfg.readReplicas >= 0) ? ["readReplicas must be a whole number of 0 or more"] : []),
      ...FLAGS.filter((k) => cfg[k] !== undefined && typeof cfg[k] !== "boolean").map((k) => `${k} must be true or false`),
      ...positive.filter((k) => cfg[k] !== undefined && (!num(cfg[k]) || (cfg[k] as number) < MIN_RATE || (cfg[k] as number) > MAX_LIMIT)).map((k) => `${k} must be a number above 0 (from 0.000001 to 1,000,000,000)`),
      ...nonNeg.filter((k) => cfg[k] !== undefined && (!num(cfg[k]) || (cfg[k] as number) < 0 || (cfg[k] as number) > 1e6)).map((k) => `${k} must be a number of 0 or more, at most 1,000,000`)];
    if (badCfg.length) { err("INVALID_SETTING", `${nodeName(n)}: ${badCfg.join("; ")}.`, { nodeId: n.id, fix: "Enter a value within the range." }); continue; }
    if (cfg.multiAZ && profile !== "advanced" && profile !== "production") {
      // Multi-AZ is billed only in the advanced and production profiles. To keep cost and reliability consistent,
      // the standard profile ignores it in both places and says so, rather than giving free redundancy.
      issues.push({ severity: "warning", code: "MULTI_AZ_IGNORED", message: `${nodeName(n)}: multi-AZ is modelled in the advanced and production profiles only; here it is ignored for both cost and reliability.`, nodeId: n.id, fix: "Switch to the advanced profile, or add a replica." });
    }
    let replicas = n.tier?.replicas ?? 1;
    if (type.maxReplicas > 1 && (n.tier?.replicas === undefined || n.tier.replicas === null) && !cfg.readReplicas) issues.push({ severity: "warning", code: "MISSING_SETTING_DEFAULTED", message: `${nodeName(n)}: no number of replicas set; 1 is used.`, nodeId: n.id, fix: "Set the number of replicas." });
    // v1 legacy: readReplicas on a relational DB → 1 primary + read replicas
    if (type.replica && typeof cfg.readReplicas === "number" && cfg.readReplicas > 0 && replicas === 1) replicas = 1 + cfg.readReplicas;
    if (!Number.isInteger(replicas) || replicas < 1 || replicas > type.maxReplicas) {
      err("INVALID_SETTING", `${nodeName(n)}: replicas must be a whole number from 1 to ${type.maxReplicas} for ${type.label}.`, { nodeId: n.id, fix: `Set replicas from 1 to ${type.maxReplicas}.` });
      continue;
    }
    const next = profile === "production" ? PRODUCTION_TYPES[type.id]?.repriced : undefined;
    if (next && priceDate < next.from) issues.push({ severity: "info", code: "PRICE_CHANGE_AHEAD", message: `${nodeName(n)}: from ${plainDate(next.from)} ${next.note}. This cost is for the time before.`, nodeId: n.id });
    const real = notCounted(n, replicas);
    if (real) issues.push({ severity: "warning", code: "COST_INCOMPLETE", message: `${nodeName(n)}: ${real}, so its real cost and capacity are not in these figures.`, nodeId: n.id, fix: "Add the missing cost under Extra costs, or choose a size from the list." });
    const defaulted: string[] = [];
    let hitPct = 0;
    if (type.settings.hitRatio !== undefined) {
      if (cfg.cacheHitRatio === undefined && type.trait !== "read_absorber") hitPct = type.settings.hitRatio * 100;
      else if (cfg.cacheHitRatio === undefined) {
        hitPct = (type.settings.hitRatio ?? 0.8) * 100;
        defaulted.push("hit_ratio");
        issues.push({ severity: "warning", code: "MISSING_SETTING_DEFAULTED", message: `${nodeName(n)}: no hit ratio set; the default ${hitPct}% is used.`, nodeId: n.id, fix: "Set the cache's hit ratio." });
      } else if (!num(cfg.cacheHitRatio) || cfg.cacheHitRatio < 0 || cfg.cacheHitRatio > 1) {
        err("INVALID_SETTING", `${nodeName(n)}: hit ratio must be from 0% to 100%.`, { nodeId: n.id });
        continue;
      } else hitPct = Math.round(cfg.cacheHitRatio * 100 * 1e9) / 1e9;
    }
    if (type.settings.hitRatio === undefined && cfg.cacheHitRatio !== undefined)
      issues.push({ severity: "warning", code: "HIT_RATIO_IGNORED", message: `${nodeName(n)}: a hit ratio has no effect on a ${type.label}. It passes every request on.`, nodeId: n.id, fix: "Remove the hit ratio, or set it on a cache or a CDN." });
    let storageGb = 0;
    if (type.settings.storageGb !== undefined) {
      if (cfg.storageGb === undefined) {
        storageGb = type.settings.storageGb;
        defaulted.push("storage_gb");
        issues.push({ severity: "warning", code: "MISSING_SETTING_DEFAULTED", message: `${nodeName(n)}: no storage size set; the default ${storageGb} GB is used.`, nodeId: n.id, fix: "Set the stored data size in GB." });
      } else if (!num(cfg.storageGb) || cfg.storageGb < 0 || cfg.storageGb > 1_000_000) {
        err("INVALID_SETTING", `${nodeName(n)}: storageGb must be from 0 to 1,000,000.`, { nodeId: n.id });
        continue;
      } else storageGb = cfg.storageGb;
    }
    if (n.commitment !== undefined && n.commitment !== null && !(COMMITMENTS as readonly unknown[]).includes(n.commitment)) { err("INVALID_SETTING", `${nodeName(n)}: commitment must be ${COMMITMENTS.join(", ")}.`, { nodeId: n.id }); continue; }
    if (n.commitment && n.commitment !== "on_demand" && profile === "standard")
      issues.push({ severity: "warning", code: "COMMITMENT_IGNORED", message: `${nodeName(n)}: the standard profile uses on-demand prices, so the commitment is ignored.`, nodeId: n.id, fix: "Switch to the advanced or production profile." });
    if (n.entryShare !== undefined && (!num(n.entryShare) || n.entryShare <= 0 || n.entryShare > MAX_LIMIT)) { err("INVALID_SETTING", `${nodeName(n)}: entryShare must be a number above 0, at most 1,000,000,000.`, { nodeId: n.id }); continue; }
    const nn: NNode = { id: n.id, type, label: typeof n.label === "string" && n.label ? n.label : n.id, tierId, row, replicas, config: cfg, commitment: n.commitment, entryShare: n.entryShare, hitPct, storageGb, defaulted };
    // the chart leaves this capacity blank, so the part never limits the design: say so instead of passing silently
    const missing = type.capacity === "user" ? "capacityRpsPerReplica" : type.capacity === "consumer" ? "consumerRatePerReplica" : null;
    if (missing && cfg[missing] === undefined && !type.documentedCapacity && !(profile === "production" && cfg.work))
      issues.push({ severity: "warning", code: "NO_CAPACITY_SET", message: `${nodeName(n)}: no ${missing === "consumerRatePerReplica" ? "consumer rate" : "capacity"} is set, so it is treated as having no limit.`, nodeId: n.id, fix: `Set how many ${missing === "consumerRatePerReplica" ? "messages" : "requests"} per second one replica handles.` });
    nodes.push(nn);
    byId.set(n.id, nn);
  }

  // edges: v1 split weights → ratio shares
  const rawEdges = edgesIn as ArchEdge[];
  const splitSum = new Map<string, number>();
  for (const e of rawEdges) if (e.fanout === "split" && e.ratio === undefined) splitSum.set(e.from, (splitSum.get(e.from) ?? 0) + (e.weight ?? 1));
  const edges: NEdge[] = [];
  const seen = new Set<string>();
  for (const e of rawEdges) {
    if (typeof e.from !== "string" || typeof e.to !== "string") { err("INVALID_SETTING", "A connection must name the component it leaves and the component it reaches, each by its id."); continue; }
    const id = edgeId(e);
    if (e.id && e.id !== id && e.id !== `${e.from}->${e.to}`) err("INVALID_ID", `Connection id '${e.id}' must be '${id}' (from ~ to).`, { edgeId: e.id });
    if (seen.has(id)) { err("DUPLICATE_ID", `Duplicate connection ${id}: only one connection may join two components in one direction.`, { edgeId: id }); continue; }
    seen.add(id);
    if (!byId.has(e.from) || !byId.has(e.to)) {
      if (!rawIds.has(e.from) || !rawIds.has(e.to))
        err("DANGLING_EDGE", `The connection ${id.replace(/~|->/, " → ")} leads to a component that does not exist.`, { edgeId: id });
      continue;
    }
    const share = e.fanout === "split" && e.ratio === undefined ? (e.weight ?? 1) / (splitSum.get(e.from) || 1) : 1;
    const { traffic, ratio } = legacyEdge(e, share);
    if (e.mode !== "sync" && e.mode !== "async") { err("INVALID_SETTING", `Connection ${id}: mode must be sync or async.`, { edgeId: id }); continue; }
    if (traffic !== "read" && traffic !== "write" && traffic !== "both") { err("INVALID_SETTING", `Edge ${id}: traffic must be read, write or both.`, { edgeId: id }); continue; }
    if (!num(ratio) || ratio < 0 || ratio > 1000) { err("INVALID_SETTING", `Edge ${id}: ratio must be from 0 to 1,000.`, { edgeId: id }); continue; }
    if (e.locality !== undefined && e.locality !== null && !(LOCALITIES as readonly unknown[]).includes(e.locality)) { err("INVALID_SETTING", `Connection ${id}: locality must be ${LOCALITIES.join(", ")}.`, { edgeId: id }); continue; }
    if (e.retryRate !== undefined && (!num(e.retryRate) || e.retryRate < 0 || e.retryRate > MAX_RETRY_RATE)) { err("INVALID_SETTING", `Connection ${id}: retryRate must be from 0 to ${MAX_RETRY_RATE}.`, { edgeId: id }); continue; }
    edges.push({ id, from: e.from, to: e.to, mode: e.mode, traffic, ratio, locality: e.locality ?? (profile === "production" ? "spread" : "same_az"), retryRate: e.retryRate ?? 0, back: false });
  }
  edges.sort((a, b) => cmpStr(a.id, b.id));

  const out = new Map<string, NEdge[]>(nodes.map((n) => [n.id, []]));
  const inc = new Map<string, NEdge[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) { out.get(e.from)!.push(e); inc.get(e.to)!.push(e); }

  const empty = rawNodes.length === 0;
  const prepared: Prepared = { issues, hasError: false, empty, w, nodes, edges, byId, out, inc, entries: [], reached: new Set(), order: [], disconnected: new Set() };
  if (empty) { issues.push({ severity: "info", code: "EMPTY_DESIGN", message: "The design has no components." }); return prepared; }

  for (const n of nodes) {
    const target = n.type.trait === "read_absorber" ? n.config.fronts : undefined;
    if (typeof target !== "string" || !target) continue;
    if (out.get(n.id)!.some((e) => e.to === target && e.traffic !== "write")) continue; // it stands in front of the part it names
    const senders = new Set(inc.get(n.id)!.filter((e) => e.traffic !== "write").map((e) => e.from));
    if (!(inc.get(target) ?? []).some((e) => senders.has(e.from) && e.traffic !== "write"))
      issues.push({ severity: "warning", code: "CACHE_FRONTS_NOTHING", message: `${nodeName(n)}: it is set to answer reads for '${target}', but no component reads from both, so it takes no load off anything.`, nodeId: n.id, fix: "Connect the component that reads the data to both the cache and the data store." });
  }

  for (const n of nodes) {
    if (!SHARES_WORK.has(n.type.id)) continue;
    const full = (kind: "read" | "write") => out.get(n.id)!.filter((e) => e.ratio >= 1 && e.to !== n.id && (e.traffic === "both" || e.traffic === kind));
    const copies = [full("read"), full("write")].sort((a, b) => b.length - a.length)[0];
    if (copies.length > 1) issues.push({ severity: "info", code: "TRAFFIC_COPIED", message: `${nodeName(n)} sends its full traffic to each of ${copies.length} components, so the load is counted ${copies.length} times.`, nodeId: n.id, fix: `If they share the work, set the traffic ratio of each connection to its share, such as ${Math.round(100 / copies.length) / 100}.` });
  }

  // Step 2: entry points, disconnected nodes, cycles, unreachable nodes, order
  const single = nodes.length === 1;
  // a part or an edge that was refused leaves its neighbours looking unconnected: name only the real fault
  const complete = nodes.length === rawNodes.length && !issues.some((i) => i.severity === "error" && i.edgeId !== undefined);
  for (const n of nodes) {
    // a part that calls itself is still an entry point; the loop is named when the cycles are broken
    const o = out.get(n.id)!.filter((e) => e.to !== n.id).length, i = inc.get(n.id)!.filter((e) => e.from !== n.id).length;
    if (o > 0 && i === 0) prepared.entries.push(n.id);
    else if (o === 0 && i === 0) {
      if (single) prepared.entries.push(n.id);
      else { prepared.disconnected.add(n.id); if (complete) issues.push({ severity: "warning", code: "DISCONNECTED_NODE", message: `${n.label} (${n.id}) is not connected: it carries no load${n.type.capacity === "elastic" ? "" : ", and its cost still counts"}.`, nodeId: n.id, fix: "Connect it or remove it." }); }
    }
  }
  const shares = prepared.entries.map((id) => byId.get(id)!).filter((n) => n.entryShare !== undefined);
  if (shares.length && shares.length < prepared.entries.length)
    issues.push({ severity: "warning", code: "ENTRY_SHARE_IGNORED", message: `Only ${shares.length} of the ${prepared.entries.length} components where requests enter have a share of the traffic, so the shares are ignored and each gets the same.`, fix: `Give every entry point a share: ${prepared.entries.filter((id) => byId.get(id)!.entryShare === undefined).join(", ")} ${prepared.entries.length - shares.length === 1 ? "has" : "have"} none.` });
  if (complete && prepared.entries.length === 0 && nodes.length > prepared.disconnected.size)
  {
    // every part has an arrow coming in, so the arrows run in a circle: name the one that closes it, which is most often
    // an answer drawn back to the part the requests come from
    const loop = closingEdge(nodes, out);
    err("NO_ENTRY_POINT", `The design has no entry point (a component with outgoing connections and no incoming one)${loop ? `: the connection from ${byId.get(loop.from)!.label} to ${byId.get(loop.to)!.label} closes a loop, so every component has one coming in` : ""}.`,
      loop ? { edgeId: loop.id, fix: "Remove that connection. An answer goes back the way the request came and needs no arrow of its own." } : { fix: "Add a component that receives the traffic, such as a load balancer." });
  }

  const state = new Map<string, 0 | 1 | 2>();
  const walk = (start: string) => {
    // iterative depth-first walk, edges in ID order
    const stack: { id: string; i: number }[] = [{ id: start, i: 0 }];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const outs = out.get(top.id)!;
      if (top.i >= outs.length) { state.set(top.id, 2); stack.pop(); continue; }
      const e = outs[top.i++];
      const s = state.get(e.to) ?? 0;
      if (s === 1) {
        e.back = true;
        issues.push({ severity: "warning", code: "CYCLE_BROKEN", message: `Connection ${e.id} closes a cycle; it carries no load.`, edgeId: e.id, fix: "Remove the connection or reverse it." });
      } else if (s === 0) { state.set(e.to, 1); stack.push({ id: e.to, i: 0 }); }
    }
  };
  for (const id of prepared.entries) if ((state.get(id) ?? 0) === 0) walk(id);
  for (const n of nodes) {
    if ((state.get(n.id) ?? 0) !== 0) prepared.reached.add(n.id);
    else if (complete && prepared.entries.length && !prepared.disconnected.has(n.id)) issues.push({ severity: "warning", code: "UNREACHABLE_NODE", message: `${n.label} (${n.id}) cannot be reached from an entry point: it carries no load.`, nodeId: n.id, fix: "Connect it to the request path." });
  }
  // Kahn's order over non-back edges among reached nodes, smallest ID first
  const indeg = new Map<string, number>();
  for (const id of prepared.reached) indeg.set(id, 0);
  for (const e of edges) if (!e.back && prepared.reached.has(e.from) && prepared.reached.has(e.to)) indeg.set(e.to, indeg.get(e.to)! + 1);
  const ready = [...prepared.reached].filter((id) => indeg.get(id) === 0).sort(cmpStr);
  while (ready.length) {
    const id = ready.shift()!;
    prepared.order.push(id);
    for (const e of out.get(id)!) {
      if (e.back || !prepared.reached.has(e.to)) continue;
      const d = indeg.get(e.to)! - 1;
      indeg.set(e.to, d);
      if (d === 0) { ready.push(e.to); ready.sort(cmpStr); }
    }
  }

  prepared.hasError = issues.some((i) => i.severity === "error");
  return prepared;
}

/** A raw node as messages name it: "Bookings database (db1)", or the id alone when there is no usable label. */
function nodeName(n: { id?: unknown; label?: unknown }): string {
  return typeof n.label === "string" && n.label && n.label !== n.id ? `${n.label} (${String(n.id)})` : String(n.id);
}

export function label(n: { label: string; id: string }): string {
  return n.label && n.label !== n.id ? `${n.label} (${n.id})` : n.id;
}
