// runEngine(architecture) → EngineResult. Steps 1 to 8, plus the extras (reliability pass,
// p95/p99 estimates, advanced-profile refinements, cost-only line items). Pure: no I/O, clock or RNG.
import type { Architecture, Profile, ArchNode, ArchEdge, ValidationIssue, EngineResult, NodeResult, EdgeResult, PValue, CostLine, Health, Check, CheckId, LimitUse, ChannelLoad, Load } from "@systemcraft/shared";
import { EXTRA_COMPONENT_ROWS, getType, CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK, REGISTRY, STANDARD, ADVANCED, AWS_CHECKED_ON, AWS_PRICES_VERSION, AWS_PRICE_ROWS, PRODUCTION, PRODUCTION_TYPES, BURSTABLE, EGRESS_BANDS, QUOTAS, AWS_LIMITS, TIER_SPECS, CHART_SOURCE, getPrice, priceFor, priceRowUrl, WORKLOAD_DEFAULTS, type PriceRow } from "@systemcraft/knowledge";
import { prepare, label, tierName, normaliseWorkload, type Prepared, type NNode, type NEdge } from "./model";
import { caps, burst, baseLatency, latencyOf, primaryShare, nodeCost, modeCost, systemCosts, refined, hasStandby, withDuration, pathPercentile, EXPONENTIAL, type Loads, type Burst, type Caps, type CostEval } from "./formulas";
import { awsLimits, awsWarnings } from "./limits";
import { ENGINE_VERSION, canonicalJSON, sha256Hex, store, pv, stateFig, cents, Decimal, cmpStr, isOk, finish, fmtNum, fmtUsd, type Work } from "./util";

export interface RunOptions {
  /** failure scenario: edge retry rates amplify load */
  failure?: boolean;
  /** skip the reliability pass (lose-one-replica runs) */
  skipReliability?: boolean;
  /** stop the lose-one-copy pass at the first loss the design does not survive: enough to know that it does not */
  firstLoss?: boolean;
  /** skip run hash and result digest (options.skipDigest) */
  skipDigest?: boolean;
  /** extra tag mixed into the run hash */
  scenario?: string;
}

/** modelVersion = "m-" + 16 hex of SHA-256(canonical JSON of {registry, pricing snapshot, constants}).
 *  The production profile hashes its own data as well; the other profiles never read it, so their version ignores it.
 *  Both are worked out once, when the file loads: the data they stand for cannot change after that. */
/** Without the day a row was checked: checking prices again without a change moves no result. */
const undated = (rows: PriceRow[]) => rows.map(({ retrievedAt: _checked, ...r }) => r);
/** The changes in what AWS bills that are in force. The rest of the day the prices were checked does not matter to a result. */
const REPRICED = Object.entries(PRODUCTION_TYPES).filter(([, t]) => t.repriced && AWS_CHECKED_ON >= t.repriced.from).map(([id]) => id).sort(cmpStr);
const versionOf = (production: boolean, parts = true): string => "m-" + sha256Hex(canonicalJSON({ ...(parts ? { registry: REGISTRY, extraPricing: undated(EXTRA_COMPONENT_ROWS) } : {}), pricing: BASE_PRICE_BOOK, constants: { STANDARD, WORKLOAD_DEFAULTS, ADVANCED, CAPACITY_MODEL_VERSION }, ...(production ? { production: { AWS_PRICES_VERSION, AWS_PRICE_ROWS: undated(AWS_PRICE_ROWS), REPRICED, PRODUCTION, PRODUCTION_TYPES, BURSTABLE, EGRESS_BANDS, QUOTAS, AWS_LIMITS, TIER_SPECS } } : {}) })).slice(0, 16);
const MODEL_VERSION = versionOf(false), PRODUCTION_VERSION = versionOf(true);
/** What of the model a run depends on: the constants and prices, and the registry rows of its own component types. A new or
 *  changed component that the design does not use leaves its run hash, and the draws seeded from it, as they were. */
const typeKey = (id: string): string => { const t = getType(id); return t ? sha256Hex(canonicalJSON({ type: t, rows: undated(EXTRA_COMPONENT_ROWS).filter((r) => t.tiers.includes(r.id) || JSON.stringify(t.pricing).includes(`"${r.id}"`)) })) : `? ${id}`; };
const TYPE_KEYS: ReadonlyMap<string, string> = new Map(REGISTRY.map((t) => [t.id, typeKey(t.id)]));
const BASE_KEY = versionOf(false, false), PRODUCTION_BASE_KEY = versionOf(true, false);
function modelKey(arch: Architecture): string {
  const ids = (Array.isArray(arch.nodes) ? arch.nodes : []).map((n) => String((n as { type?: unknown } | null)?.type)), used = [...new Set(ids.map((id) => { const t = getType(id); return t ? TYPE_KEYS.get(t.id)! : `? ${id}`; }))].sort(cmpStr);
  const items = (Array.isArray(arch.lineItems) ? arch.lineItems : []).map((l) => getPrice(String((l as { priceId?: unknown } | null)?.priceId)) ?? null);
  return sha256Hex(canonicalJSON({ base: arch.profile === "production" ? PRODUCTION_BASE_KEY : BASE_KEY, used, items }));
}
export const modelVersion = (profile: Profile = "standard"): string => (profile === "production" ? PRODUCTION_VERSION : MODEL_VERSION);

const priceBookOf = (arch: Architecture) => (arch.profile === "production" ? `${arch.priceBookVersion} + ${AWS_PRICES_VERSION}` : arch.priceBookVersion);

/** Run hash: the engine input (positions and labels excluded), the workload and the part of the model it depends on. */
export function computeRunHash(arch: Architecture, scenario?: string): string {
  // tolerant of malformed input (non-object nodes or edges): the hash is computed before validation
  const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
  const nodes = Array.isArray(arch.nodes) ? arch.nodes : [];
  const edges = Array.isArray(arch.edges) ? arch.edges : [];
  const engineInput = {
    nodes: nodes.map((n) => { if (!obj(n)) return n; const { position: _p, label: _l, ...rest } = n as ArchNode; return rest; })
      .sort((a, b) => cmpStr(String((a as { id?: unknown })?.id), String((b as { id?: unknown })?.id))),
    edges: edges.map((e) => { if (!obj(e)) return e; const { id: _i, ...rest } = e as ArchEdge; return rest; })
      .sort((a, b) => cmpStr(`${(a as ArchEdge)?.from}~${(a as ArchEdge)?.to}`, `${(b as ArchEdge)?.from}~${(b as ArchEdge)?.to}`)),
    lineItems: arch.lineItems ?? [],
    multiTenant: arch.multiTenant ?? false,
    ...(arch.profile === "production" && arch.quotas ? { quotas: arch.quotas } : {}),
    ...(arch.profile === "production" && arch.priceDate !== undefined ? { priceDate: arch.priceDate } : {}),
  };
  // the workload as the engine reads it, so spelling out a default does not change the hash; an invalid
  // workload is hashed as written (its diagnostics depend on the raw values)
  const wIssues: ValidationIssue[] = [];
  const nw = normaliseWorkload(arch, wIssues);
  const workload = wIssues.length ? { raw: arch.workload ?? null, constraints: arch.constraints ?? null } : { ...nw, latencyStat: nw.latencyStat === "mean" ? null : nw.latencyStat };
  return sha256Hex(canonicalJSON({ engineVersion: ENGINE_VERSION, profile: arch.profile ?? "standard", engineInput, workload, model: modelKey(arch), priceBookVersion: arch.priceBookVersion, scenario: scenario ?? null }));
}

export function computeRunId(arch: Architecture, scenario?: string): string {
  return "run_" + computeRunHash(arch, scenario).slice(0, 16);
}

const PASSED_ON = {
  pass_through: { r: 1, w: 1 },
  buffer: { r: 1, w: 1 },
  sink: { r: 0, w: 0 },
} as const;

/** Cache-aside drawing: a cache that fronts e.to, called by the same sender. */
const asideCaches = (p: Prepared, from: string, e: NEdge) => p.out.get(from)!.filter((c) => { const n = p.byId.get(c.to)!; return n.type.trait === "read_absorber" && n.config.fronts === e.to && c.traffic !== "write" && !c.back; });

/** The share of the reads on edge e that still reach e.to: a cache beside it answers its hit ratio of the reads it is
 *  sent, and no others. Caches that are each sent a part of the reads add up; caches sent more than all of them between
 *  them see the same reads, so each one works on what the others missed. */
function missedShare(p: Prepared, from: string, e: NEdge): number {
  const caches = asideCaches(p, from, e).map((c) => ({ sent: Math.min(1, c.ratio / e.ratio), hit: p.byId.get(c.to)!.hitPct }));
  if (!caches.length) return 1;
  const split = caches.reduce((s, c) => s + c.sent, 0) <= 1 + 1e-9;
  return split ? (100 - caches.reduce((s, c) => s + c.sent * c.hit, 0)) / 100 : caches.reduce((s, c) => (s * (100 - c.sent * c.hit)) / 100, 1);
}

/** Step 3: propagate shares (percent). Returns per-node and per-edge shares. */
export function propagate(p: Prepared, failure = false) {
  const shares = new Map<string, Loads>(p.nodes.map((n) => [n.id, { rs: 0, ws: 0, rb: 0, wb: 0 }]));
  const edgeShares = new Map<string, Loads>(p.edges.map((e) => [e.id, { rs: 0, ws: 0, rb: 0, wb: 0 }]));
  const E = p.entries.length;
  const entryW = p.entries.map((id) => p.byId.get(id)!.entryShare);
  const useShares = entryW.every((x) => x !== undefined && x > 0);
  const sumW: number = useShares ? entryW.reduce<number>((acc, x) => acc + (x ?? 0), 0) : E;
  p.entries.forEach((id, i) => {
    const s = shares.get(id)!;
    const k = useShares ? (entryW[i] as number) / sumW : 1 / E;
    s.rs = useShares ? p.w.r * k : p.w.r / E;
    s.ws = useShares ? (100 - p.w.r) * k : (100 - p.w.r) / E;
  });
  for (const id of p.order) {
    const n = p.byId.get(id)!;
    const s = shares.get(id)!;
    const trait = n.type.trait;
    const rp = trait === "read_absorber" || n.type.settings.hitRatio !== undefined ? (100 - n.hitPct) / 100 : PASSED_ON[trait].r;
    const wp = trait === "read_absorber" ? 1 : PASSED_ON[trait].w;
    const fw = { rs: s.rs * rp, rb: s.rb * rp, ws: s.ws * wp, wb: s.wb * wp };
    for (const e of p.out.get(id)!) {
      if (e.back || !p.reached.has(e.to)) continue;
      if (trait === "sink") continue;
      const amp = failure ? 1 + e.retryRate : 1;
      let rf = e.traffic === "read" || e.traffic === "both" ? e.ratio * amp : 0;
      if (rf > 0) rf *= missedShare(p, id, e);
      const wf = e.traffic === "write" || e.traffic === "both" ? e.ratio * amp : 0;
      const es = edgeShares.get(e.id)!;
      if (trait === "buffer") {
        es.rb = (fw.rs + fw.rb) * rf;
        es.wb = (fw.ws + fw.wb) * wf;
      } else {
        es.rs = fw.rs * rf; es.rb = fw.rb * rf; es.ws = fw.ws * wf; es.wb = fw.wb * wf;
      }
      const t = shares.get(e.to)!;
      t.rs += es.rs; t.rb += es.rb; t.ws += es.ws; t.wb += es.wb;
    }
  }
  return { shares, edgeShares };
}

const shareSum = (l: Loads) => l.rs + l.ws + l.rb + l.wb;
export const toLoads = (s: Loads, peak: number): Loads => ({ rs: (peak * s.rs) / 100, ws: (peak * s.ws) / 100, rb: (peak * s.rb) / 100, wb: (peak * s.wb) / 100 });

/** Step 3 plus the request path: shares, live edges and the nodes on the request path. Adds the edge diagnostics to p.issues. */
export function analyse(p: Prepared, failure = false) {
  const { shares, edgeShares } = propagate(p, failure);
  const liveEdge = (e: NEdge) => !e.back && shareSum(edgeShares.get(e.id)!) > 1e-12;
  for (const e of p.edges) {
    const from = p.byId.get(e.from)!;
    if (from.type.trait === "sink" && !e.back) p.issues.push({ severity: "warning", code: "EDGE_FROM_SINK", message: `The connection from ${label(from)} to ${label(p.byId.get(e.to)!)} carries no load: ${label(from)} answers requests, and does not call other components.`, edgeId: e.id, fix: "Remove the connection, or reverse it." });
    const to = p.byId.get(e.to)!;
    if (liveEdge(e) && e.traffic !== "write") for (const c of asideCaches(p, e.from, e))
      if (p.out.get(c.to)!.some((x) => x.to === e.to && x.traffic !== "write" && liveEdge(x)))
        p.issues.push({ severity: "warning", code: "MISSES_COUNTED_TWICE", message: `${label(p.byId.get(c.to)!)} stands beside ${label(to)} and also calls it, so the reads it misses reach ${label(to)} twice.`, edgeId: e.id, fix: `Remove the reads from one of the two connections into ${label(to)}.` });
    if (e.mode === "async" && from.type.trait !== "buffer" && !e.back && to.type.trait === "buffer")
      p.issues.push({ severity: "info", code: "ASYNC_INTO_QUEUE", message: `The connection from ${label(from)} to ${label(to)} counts as a normal call: the caller waits until the queue has taken the message. The work after the queue is what happens later.`, edgeId: e.id, fix: "Nothing to fix. It is drawn as a direct call for that reason." });
    else if (e.mode === "async" && from.type.trait !== "buffer" && !e.back)
      p.issues.push({ severity: "warning", code: "ASYNC_WITHOUT_QUEUE", message: `The queued connection from ${label(from)} to ${label(p.byId.get(e.to)!)} does not start at a queue, so its traffic counts as direct calls that the caller does not wait for.`, edgeId: e.id, fix: "Insert a queue on this connection." });
  }
  // a cache keeps copies of data that lives elsewhere: with no store behind it or beside it, what it misses is lost
  for (const n of p.nodes) if (n.type.trait === "read_absorber" && p.reached.has(n.id)) {
    // a store behind a second cache is behind this one too
    // each cache is looked at once: walking every route would take for ever when many caches call each other
    const calls = (start: string): boolean => {
      const seen = new Set([n.id, start]), next = [start];
      while (next.length) for (const e of p.out.get(next.pop()!)!) if (liveEdge(e) && !seen.has(e.to)) {
        if (p.byId.get(e.to)!.type.trait !== "read_absorber") return true;
        seen.add(e.to); next.push(e.to);
      }
      return false;
    };
    if (calls(n.id) || p.edges.some((e) => e.to === n.id && !e.back && calls(e.from))) continue;
    p.issues.push({ severity: "warning", code: "CACHE_WITHOUT_STORE", message: `${label(n)} has no data store behind it or beside it: the reads it cannot answer, and every write, have nowhere to go.`, nodeId: n.id, fix: "Add the store the data lives in, and connect it." });
  }
  // a cache drawn beside its store, with nothing that says which reads it answers: the store still gets them all
  for (const n of p.nodes) if (n.type.trait === "read_absorber" && p.reached.has(n.id) && !n.config.fronts && !p.out.get(n.id)!.some(liveEdge)) {
    const stores = [...new Set(p.edges.filter((e) => e.to === n.id && liveEdge(e) && e.traffic !== "write").flatMap((c) => p.out.get(c.from)!.filter((e) => liveEdge(e) && e.traffic !== "write" && p.byId.get(e.to)!.type.trait === "sink").map((e) => e.to)))].map((id) => p.byId.get(id)!);
    if (stores.length) p.issues.push({ severity: "warning", code: "CACHE_TAKES_NOTHING", message: `${label(n)} takes no reads off ${stores.map(label).join(" or ")}: it stands beside ${stores.length > 1 ? "them" : "it"}, and nothing says which reads it answers.`, nodeId: n.id, fix: "Choose what it answers reads for in its settings, or connect it between the two." });
  }
  // a part that sends its reads or its writes on, but not the other kind: what is left ends there. Deleting the cache in
  // the middle of the reads does this, and the design then looks lighter and cheaper than it is
  for (const n of p.nodes) if (n.type.trait !== "read_absorber" && n.type.trait !== "sink" && p.reached.has(n.id)) {
    const outs = p.out.get(n.id)!.filter((e) => !e.back), into = shares.get(n.id)!;
    if (!outs.length) continue;
    const stops = (kind: "read" | "write", amount: number) => amount > 1e-12 && !outs.some((e) => e.ratio > 0 && (e.traffic === kind || e.traffic === "both"));
    const reads = stops("read", into.rs + into.rb), writes = stops("write", into.ws + into.wb), off = outs.filter((e) => e.ratio === 0 && (e.traffic === "both" || e.traffic === (reads ? "read" : "write")));
    if (!reads && !writes) continue;
    if (off.length) {
      const what = reads && writes ? "requests" : reads ? "reads" : "writes";
      p.issues.push({ severity: "warning", code: reads ? "READS_STOP_HERE" : "WRITES_STOP_HERE", message: `The ${what} that reach ${label(n)} go no further: the traffic ratio of ${off.length > 1 ? "its connections" : `its connection to ${label(p.byId.get(off[0].to)!)}`} is 0. The load, the cost and the latency after it are too low.`, nodeId: n.id, fix: "Set the traffic ratio above 0 (1 sends every request on), or remove the connection." });
      continue;
    }
    const word = reads ? "reads" : "writes", other = reads ? "writes" : "reads";
    p.issues.push({ severity: "warning", code: reads ? "READS_STOP_HERE" : "WRITES_STOP_HERE", message: `The ${word} that reach ${label(n)} go no further: ${outs.length > 1 ? "its connections carry" : "its only connection carries"} ${other} alone. If they need stored data, the load, the cost and the latency are too low.`, nodeId: n.id, fix: `Connect ${label(n)} to the component that answers its ${word}, or let a connection it has carry both.` });
  }
  // whoever asks for a read through a queue gets no answer on that request: the time shown is only that of handing it over
  for (const n of p.nodes) if (n.type.trait === "buffer" && p.reached.has(n.id)) {
    const into = shares.get(n.id)!;
    if (into.rs + into.rb > 1e-12 && p.out.get(n.id)!.some((e) => !e.back)) p.issues.push({ severity: "info", code: "READS_THROUGH_QUEUE", message: `Some reads go through ${label(n)}. A queue hands work on for later, so the latency counts the hand-over and not the answer to those reads.`, nodeId: n.id, fix: `Let the connection into ${label(n)} carry writes alone, and send the reads straight to the component that answers them.` });
  }
  // request path: reachable from an entry along live sync edges that do not leave a buffer node
  const onPath = new Set<string>();
  const pathEdge = (e: NEdge) => liveEdge(e) && e.mode === "sync" && p.byId.get(e.from)!.type.trait !== "buffer";
  const stack = [...p.entries];
  while (stack.length) {
    const id = stack.pop()!;
    if (onPath.has(id)) continue;
    onPath.add(id);
    for (const e of p.out.get(id)!) if (pathEdge(e)) stack.push(e.to);
  }
  return { shares, edgeShares, liveEdge, pathEdge, onPath };
}

/** Peak loads per node in requests per second. */
export function peakLoads(shares: Map<string, Loads>, peak: number): Map<string, Loads> {
  return new Map([...shares].map(([id, s]) => [id, toLoads(s, peak)]));
}

/** F-LAT-03 over a latency map: the slowest route a read takes and the slowest a write takes, and the slower of the two.
 *  A route never joins a connection that carries only reads to one that carries only writes, as no request goes that way.
 *  worst: null when saturated. from: the time from each part to the end of its slowest route, null when that is saturated. */
export function worstPath(p: Prepared, a: Pick<ReturnType<typeof analyse>, "onPath" | "pathEdge" | "shares" | "edgeShares">, lat: Map<string, number | null>): { worst: number | null; path: string[]; saturated: boolean; from: Map<string, number | null> } {
  const from = new Map<string, number | null>();
  let saturated = false, worst: number | null = null, path: string[] = [];
  for (const kind of ["rs", "ws"] as const) {
    const time = new Map<string, number | null>(), next = new Map<string, string | null>();
    for (const id of [...p.order].reverse()) {
      if (!a.onPath.has(id) || a.shares.get(id)![kind] <= 1e-12) continue;
      const l = lat.get(id);
      let best = 0, bestId: string | null = null, sat = l === null || l === undefined;
      if (sat) saturated = true;
      else for (const e of p.out.get(id)!) {
        if (!a.pathEdge(e) || a.edgeShares.get(e.id)![kind] <= 1e-12) continue;
        const pl = time.get(e.to);
        if (pl === null || pl === undefined) { sat = true; continue; }
        if (bestId === null || pl > best || (pl === best && cmpStr(e.to, bestId) < 0)) { best = pl; bestId = e.to; }
      }
      const total = sat ? null : l! + best, was = from.get(id);
      time.set(id, total);
      next.set(id, bestId);
      from.set(id, total === null || was === null ? null : Math.max(total, was ?? 0));
    }
    let entry: string | null = null, slowest = 0;
    for (const e of p.entries) {
      const pl = time.get(e);
      if (pl === null || pl === undefined) continue;
      if (entry === null || pl > slowest || (pl === slowest && cmpStr(e, entry) < 0)) { slowest = pl; entry = e; }
    }
    if (entry === null || (worst !== null && slowest <= worst)) continue;
    worst = slowest;
    path = [];
    for (let cur: string | null = entry; cur; cur = next.get(cur) ?? null) path.push(cur);
  }
  return saturated ? { worst: null, path: [], saturated, from } : { worst, path, saturated, from };
}

interface NodeCalc {
  n: NNode;
  shares: Loads;
  loads: Loads;
  k: Caps;
  b: Burst;
  B: number;
  Bsource: string;
  latency: number | null;
  onPath: boolean;
  cost: CostEval;
  hasBuffered: boolean;
  /** buffer-node figures (F-BURST-06) */
  qBacklog?: number | null;
  qLag?: number | null;
  qNA?: boolean;
  flags: Set<string>;
}

function invalidResult(arch: Architecture, p: Prepared, runId: string, runHash: string): EngineResult {
  const z = (unit: string): PValue => stateFig("NOT_APPLICABLE", unit, "not computed: the input has errors", runId);
  return {
    runId, runHash, resultDigest: "", engineVersion: ENGINE_VERSION, modelVersion: modelVersion(arch.profile), profile: arch.profile,
    priceBookVersion: priceBookOf(arch), capacityModelVersion: arch.capacityModelVersion,
    issues: p.issues, nodes: [], edges: [], costLines: [], monthlyCost: z("usd_per_month"), costAlways: z("usd_per_month"), costDuringPeak: z("usd_per_month"),
    latency: { mean: z("ms"), expected: z("ms"), p95: z("ms"), p99: z("ms"), criticalPath: [], budgetShare: [] },
    checks: [], verdict: "INVALID",
    feasibility: { utilisationOk: false, drainOk: false, latencyOk: false, budgetOk: false, reasons: p.issues.filter((i) => i.severity === "error").map((i) => i.message), bindingNodeIds: [], peakRps: z("rps"), latencyUsed: z("ms") },
    reliability: { availability: z("ratio"), spofNodeIds: [], resilient: null, resilienceNotes: [], noisyNeighbourNodeIds: [] },
    figures: {}, selfChecks: { loadBalance: false, costsSum: false, notes: ["validation failed"] },
  };
}

/** the largest bill whose cents are still exact, and the largest other figure, both far above any real system */
const MAX_USD = 1e13, MAX_FIGURE = 1e18;

export function runEngine(arch: Architecture, opts: RunOptions = {}): EngineResult { return finish(runEngineWork(arch, opts)); }

/** The same run in steps: it stops between the runs that lose one copy, which are most of the work on a large design, so
 *  that a server can answer other requests in between. */
export function* runEngineWork(arch: Architecture, opts: RunOptions = {}): Work<EngineResult> {
  // not a design at all: an answer that says so, never an exception
  if (!arch || typeof arch !== "object" || Array.isArray(arch)) arch = { nodes: null } as unknown as Architecture;
  const scenarioTag = [opts.scenario, opts.failure ? "failure" : null].filter(Boolean).join("|") || undefined;
  const runHash = opts.skipDigest ? "" : computeRunHash(arch, scenarioTag);
  const runId = opts.skipDigest ? "run_unhashed" : "run_" + runHash.slice(0, 16);
  const p = prepare(arch);
  if (arch.priceBookVersion && arch.priceBookVersion !== BASE_PRICE_BOOK.version)
    p.issues.push({ severity: "error", code: "PRICE_BOOK", message: `Unknown price book '${arch.priceBookVersion}' (available: ${BASE_PRICE_BOOK.version}).` });
  if (arch.capacityModelVersion && arch.capacityModelVersion !== CAPACITY_MODEL_VERSION && arch.capacityModelVersion !== "capmodel-v1")
    p.issues.push({ severity: "error", code: "CAPACITY_MODEL", message: `Unknown capacity model '${arch.capacityModelVersion}' (available: ${CAPACITY_MODEL_VERSION}).` });
  p.hasError = p.issues.some((i) => i.severity === "error");
  if (p.hasError) return invalidResult(arch, p, runId, runHash);

  const profile = arch.profile ?? "standard";
  const w = p.w;
  const figures: Record<string, PValue> = {};
  const put = (id: string, f: PValue) => { f.id = id; figures[id] = f; return f; };
  const PCT = "percent";

  if (p.empty) {
    const zero = pv(0, "usd_per_month", "empty design", {}, "EMPTY_DESIGN", runId);
    const res = invalidResult(arch, p, runId, runHash);
    const zl = pv(0, "ms", "empty design", {}, "EMPTY_DESIGN", runId);
    return { ...res, verdict: "FEASIBLE", monthlyCost: put("total.cost", zero), costAlways: put("total.cost.always", { ...zero }), costDuringPeak: put("total.cost.during_peak", { ...zero }),
      latency: { mean: put("path.worst.latency", zl), expected: put("path.expected.latency", { ...zl }), p95: { ...zl }, p99: { ...zl }, criticalPath: [], budgetShare: [] },
      feasibility: { ...res.feasibility, utilisationOk: true, drainOk: true, latencyOk: true, budgetOk: true, reasons: [] }, figures, selfChecks: { loadBalance: true, costsSum: true, notes: [] } };
  }

  // Step 3: load
  const { shares, edgeShares, liveEdge, pathEdge, onPath } = analyse(p, opts.failure);

  // Steps 4, 5 and 7 per node
  const calc = new Map<string, NodeCalc>();
  for (const n of p.nodes) {
    const s = shares.get(n.id)!;
    const loads = toLoads(s, w.peak);
    const k = caps(n.type, n.row, n.replicas, n.config, profile);
    const b = burst(loads, k, w);
    const { B, source } = baseLatency(n.type, n.row, n.config, profile);
    const lat = onPath.has(n.id) ? latencyOf(n.type, B, b, k, n.replicas, profile, loads, n.config.cs2, n.config.observedLatency?.kneePct) : null;
    const cost = nodeCost(n.type, n.row, n.replicas, loads, b, n.config, n.storageGb, w, profile, n.commitment);
    const flags = new Set<string>();
    if (n.defaulted.length) flags.add("default_applied");
    calc.set(n.id, { n, shares: s, loads, k, b, B, Bsource: source, latency: lat, onPath: onPath.has(n.id), cost, hasBuffered: s.rb + s.wb > 1e-12, flags });
  }

  // F-BURST-06: a buffer node shows its own messages that are still waiting when the peak ends, and the longest wait
  // among its receivers. A receiver that serves only part of what a peak brings leaves the same part of the queue's
  // messages waiting, whatever number of calls each message makes on the way and whoever else calls that receiver.
  for (const n of p.nodes) {
    if (n.type.trait !== "buffer") continue;
    const c = calc.get(n.id)!;
    const outs = p.out.get(n.id)!.filter((e) => !e.back);
    if (outs.length === 0) {
      if (c.hasBuffered) { c.qBacklog = c.b.drain === null ? null : c.b.backlog; c.qLag = c.b.drain === null ? null : c.b.backlog > 0 ? (w.T * c.b.excess) / (w.ucap - c.b.us / w.m) / 60 : 0; }
      else c.qNA = true;
      p.issues.push({ severity: "warning", code: "QUEUE_WITHOUT_CONSUMER", message: `${label(n)} has no consumer: nothing reads from it.`, nodeId: n.id, fix: "Connect the queue to the service that reads from it." });
      continue;
    }
    // receivers: reachable along live edges without passing through another buffer
    const behind = (start: string): string[] => {
      const found: string[] = [], seen = new Set<string>([n.id]), stack = [start];
      while (stack.length) {
        const id = stack.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        if (calc.get(id)!.hasBuffered) found.push(id);
        if (p.byId.get(id)!.type.trait === "buffer") continue;
        for (const e of p.out.get(id)!) if (liveEdge(e)) stack.push(e.to);
      }
      return found;
    };
    const own = shareSum(c.loads), live = outs.filter(liveEdge);
    /** each reader of the queue: the part of the messages it takes, and the parts that take part in handling them */
    const readers = live.map((e) => ({ takes: own > 0 ? Math.min(1, (w.peak * shareSum(edgeShares.get(e.id)!)) / 100 / own) : 0, parts: behind(e.to) }));
    const recv = [...new Set(readers.flatMap((r) => r.parts))].sort(cmpStr);
    // a broker that takes messages from another queue and is itself too slow is the part its own messages wait for
    if (c.hasBuffered && (c.b.drain === null || c.b.backlog > 0)) recv.push(n.id);
    if (recv.some((id) => calc.get(id)!.b.drain === null)) { c.qBacklog = null; c.qLag = null; continue; }
    if (!recv.some((id) => calc.get(id)!.b.backlog > 0)) { c.qBacklog = 0; c.qLag = 0; continue; }
    /** the part of a peak's messages that a part leaves waiting */
    const left = (id: string) => { const b = calc.get(id)!.b; return b.backlog > 0 && b.ub > 0 ? b.excess / b.ub : 0; };
    const waits = readers.map((r) => r.takes * Math.max(0, ...r.parts.map(left)));
    // readers that share the messages out add up; when each message goes to every reader, the slowest decides
    const shared = readers.reduce((t, r) => t + r.takes, 0) <= 1 + 1e-9;
    const unread = shared ? waits.reduce((t, x) => t + x, 0) : Math.max(0, ...waits);
    c.qBacklog = own * w.T * Math.max(unread, c.hasBuffered ? left(n.id) : 0);
    c.qLag = Math.max(...recv.map((id) => calc.get(id)!.b).filter((b) => b.backlog > 0).map((b) => (w.T * b.excess) / (w.ucap - b.us / w.m) / 60));
  }

  // Step 6: latency paths
  const routes = worstPath(p, { onPath, pathEdge, shares, edgeShares }, new Map([...calc].map(([id, c]) => [id, c.latency])));
  const pathLat = routes.from, worst = routes.worst, criticalPath = routes.path, anySat = routes.saturated;
  // a function is billed while it waits for the parts it calls, so its run time is known only now
  for (const [id, c] of calc) c.cost = withDuration(c.cost, c.n.type, w, c.onPath ? pathLat.get(id) ?? null : c.B, profile);
  let expected = 0;
  for (const c of calc.values()) {
    if (!c.onPath || c.latency === null) continue;
    const share = w.peak > 0 ? (c.loads.rs + c.loads.ws) / w.peak : (c.shares.rs + c.shares.ws) / 100;
    expected += share * c.latency;
  }

  // F-LAT counts each part once per request. When a caller makes several calls to a part, that holds only if they run
  // in parallel: say so, with the figure for one after another left to the user's judgement.
  for (const [i, id] of criticalPath.entries()) {
    const e = i > 0 ? p.out.get(criticalPath[i - 1])!.find((x) => x.to === id && pathEdge(x)) : undefined;
    if (e && e.ratio > 1) p.issues.push({ severity: "warning", code: "REPEATED_CALLS_IN_PARALLEL", message: `${label(p.byId.get(id)!)} is called ${e.ratio} times per request, and worst-path latency counts it once: that assumes the calls run in parallel.`, edgeId: e.id, fix: "If the calls run one after another, allow for the extra time in the latency limit." });
  }

  // F-LAT-05: downstream_of_saturated
  const satNodes = [...calc.values()].filter((c) => c.onPath && c.latency === null).map((c) => c.n.id);
  if (satNodes.length) {
    const stack: string[] = [];
    for (const id of satNodes) for (const e of p.out.get(id)!) if (liveEdge(e)) stack.push(e.to);
    const seen = new Set<string>();
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      calc.get(id)!.flags.add("downstream_of_saturated");
      for (const e of p.out.get(id)!) if (liveEdge(e)) stack.push(e.to);
    }
  }

  // ---------- figures ----------
  put("input.rps", pv(w.rps, "rps", "workload", {}, "workload", runId));
  put("input.read_pct", pv(store(w.r), PCT, "workload", {}, "workload", runId));
  put("input.payload_kb", pv(w.payloadKb, "kb", "workload", {}, "workload", runId));
  put("input.peak_multiplier", pv(w.m, "factor", "workload", {}, "workload", runId));
  put("input.peak_rate", pv(store(w.peak), "rps", "rps × peakMultiplier", { rps: w.rps, m: w.m }, "workload", runId));
  put("input.target_utilisation", pv(w.t, PCT, "workload", {}, "workload", runId));
  if (w.budget !== null) put("input.budget", pv(w.budget, "usd_per_month", "workload", {}, "workload", runId));
  if (w.maxLatency !== null) put("input.max_latency", pv(w.maxLatency, "ms", "workload", {}, "workload", runId));

  const nodeResults: NodeResult[] = [];
  const costLines: CostLine[] = [];
  let totalAlways = new Decimal(0), totalPeak = new Decimal(0);
  const chartSrc = BASE_PRICE_BOOK.title;
  const priceSrc = (r: PriceRow) => `${r.source === CHART_SOURCE ? chartSrc : r.source}, row ${r.id}`;
  for (const n of p.nodes) {
    const c = calc.get(n.id)!;
    const id = n.id;
    const pre = `node.${id}`;
    const fl = [...c.flags];
    const L = c.loads;
    const load = L.rs + L.ws + L.rb + L.wb;
    put(`${pre}.replicas`, pv(n.replicas, "count", "setting", {}, "design", runId, { nodeId: id }));
    if (n.type.trait === "read_absorber" || n.hitPct > 0) put(`${pre}.hit_ratio`, pv(store(n.hitPct), PCT, "setting", {}, n.defaulted.includes("hit_ratio") ? "default (assumed)" : "design", runId, { nodeId: id, flags: n.defaulted.includes("hit_ratio") ? ["default_applied"] : [] }));
    if (n.type.settings.storageGb !== undefined) put(`${pre}.storage_gb`, pv(n.storageGb, "gb", "setting", {}, "design", runId, { nodeId: id }));
    const loadFig = (sfx: string, v: number, formula: string) => put(`${pre}.${sfx}`, pv(store(v), "rps", formula, { peak: store(w.peak) }, "F-LOAD-05", runId, { nodeId: id, flags: fl, formulaId: "F-LOAD-05" }));
    const totalRps = loadFig("load", load, "peak × (sum of the four shares) ÷ 100");
    loadFig("load.read", L.rs + L.rb, "load.read.sync + load.read.buffered");
    loadFig("load.write", L.ws + L.wb, "load.write.sync + load.write.buffered");
    loadFig("load.sync", L.rs + L.ws, "load.read.sync + load.write.sync");
    loadFig("load.buffered", L.rb + L.wb, "load.read.buffered + load.write.buffered");
    loadFig("load.normal", load / w.m, "load ÷ peakMultiplier");
    const limited = c.k.C !== null;
    const na = (unit: string, formula: string) => stateFig("NOT_APPLICABLE", unit, formula, runId, { nodeId: id, inputs: {}, source: c.k.source });
    const capFig = put(`${pre}.capacity`, limited
      ? pv(store(c.k.capacity), "rps", "C + (n − 1) × Cr", { C: c.k.C as number, n: n.replicas, Cr: c.k.Cr }, c.k.source, runId, { nodeId: id, formulaId: "F-CAP-01" })
      : na("rps", "no capacity limit"));
    const ceilingV = load > 0 && limited ? load / ((L.rs + L.rb) / c.k.capR + (L.ws + L.wb) / c.k.capW) : c.k.capacity;
    const ceilFig = put(`${pre}.ceiling`, limited ? pv(store(ceilingV), "rps", "load ÷ (load.read ÷ capR + load.write ÷ capW)", { capR: c.k.capR, capW: c.k.capW }, c.k.source, runId, { nodeId: id, formulaId: "F-CAP-05" }) : na("rps", "no capacity limit"));
    const uf = (sfx: string, v: number, formula: string, fid: string, inputs: Record<string, number>) => put(`${pre}.${sfx}`, limited
      ? pv(store(v * 100), PCT, formula, { ...inputs, capR: store(c.k.capR, 6), capW: store(c.k.capW, 6) }, "F-CAP-02", runId, { nodeId: id, flags: fl, formulaId: fid })
      : na(PCT, "no capacity limit"));
    const uSync = uf("utilisation.sync", c.b.us, "(load.read.sync ÷ capR + load.write.sync ÷ capW) × 100", "F-CAP-04", { "load.read.sync": store(L.rs, 6), "load.write.sync": store(L.ws, 6) });
    const uBuf = uf("utilisation.buffered", c.b.ub, "(load.read.buffered ÷ capR + load.write.buffered ÷ capW) × 100", "F-CAP-04", { "load.read.buffered": store(L.rb, 6), "load.write.buffered": store(L.wb, 6) });
    const uAll = uf("utilisation", c.b.u, "(load.read ÷ capR + load.write ÷ capW) × 100", "F-CAP-04", { "load.read": store(L.rs + L.rb, 6), "load.write": store(L.ws + L.wb, 6) });
    const uNorm = uf("utilisation.normal", c.b.un, "utilisation ÷ peakMultiplier", "F-CAP-04", { utilisation: store(c.b.u * 100), peakMultiplier: w.m });
    const uServed = uf("utilisation.served", c.b.served, "max(utilisation.sync, min(utilisation, target))", "F-BURST-03", { "utilisation.sync": store(c.b.us * 100), utilisation: store(c.b.u * 100) });

    // backlog and drain
    let backlog: PValue | undefined, drainF: PValue | undefined, lag: PValue | undefined;
    if (n.type.trait === "buffer") {
      if (c.qNA) {
        backlog = put(`${pre}.backlog.peak`, na("messages", "queue without consumer"));
        lag = put(`${pre}.lag.peak`, na("minutes", "queue without consumer"));
      } else if (c.qBacklog === null) {
        backlog = put(`${pre}.backlog.peak`, stateFig("NEVER_DRAINS", "messages", "load × T × the part of a peak that the readers leave waiting", runId, { nodeId: id, formulaId: "F-BURST-06" }));
        lag = put(`${pre}.lag.peak`, stateFig("NEVER_DRAINS", "minutes", "T × excess(w) ÷ (target − utilisation.sync(w) ÷ m) ÷ 60", runId, { nodeId: id, formulaId: "F-BURST-06" }));
      } else {
        backlog = put(`${pre}.backlog.peak`, pv(store(c.qBacklog ?? 0), "messages", "load × T × the part of a peak that the readers leave waiting (excess ÷ utilisation.buffered of the slowest component behind each reader, added up over readers that share the messages)", { T: w.T, load: store(shareSum(c.loads)) }, "F-BURST-06", runId, { nodeId: id, formulaId: "F-BURST-06" }));
        lag = put(`${pre}.lag.peak`, pv(store(c.qLag ?? 0), "minutes", "T × excess(w) ÷ (target − utilisation.sync(w) ÷ m) ÷ 60", { T: w.T }, "F-BURST-06", runId, { nodeId: id, formulaId: "F-BURST-06" }));
      }
    } else if (c.hasBuffered) {
      backlog = put(`${pre}.backlog.peak`, pv(store(c.b.backlog), "messages", "load.buffered × (excess ÷ utilisation.buffered) × T", { T: w.T, excess: store(c.b.excess, 6) }, "F-BURST-04", runId, { nodeId: id, formulaId: "F-BURST-04" }));
    }
    if (c.hasBuffered) {
      drainF = put(`${pre}.drain.minutes`, c.b.drain === null
        ? stateFig("NEVER_DRAINS", "minutes", "excess > 0 and (target − utilisation.normal ≤ 0, or no normal hours, or it takes longer than the time to the next peak)", runId, { nodeId: id, formulaId: "F-BURST-05" })
        : pv(store(c.b.drain), "minutes", "T × excess ÷ (target − utilisation.normal) ÷ 60", { T: w.T, excess: store(c.b.excess, 6), un: store(c.b.un, 6) }, "F-BURST-05", runId, { nodeId: id, formulaId: "F-BURST-05" }));
    }

    // health (F-HEALTH-01) on stored values
    let health: Health = "healthy";
    let basis: NodeResult["healthBasis"] = "peak_utilisation";
    const drainPass = c.b.drain !== null && store(c.b.drain) <= w.completionWindowMin;
    if (!limited) { health = "healthy"; basis = "no_capacity_limit"; }
    else if (c.b.usPct > STANDARD.criticalAbovePct) health = "critical";
    else if (c.b.excess <= 0) health = c.b.uPct < STANDARD.healthyBelowPct ? "healthy" : c.b.uPct <= STANDARD.criticalAbovePct ? "warning" : "critical";
    else { basis = "drain_time"; health = drainPass ? "saturated_draining" : "critical"; }

    // latency
    const shared = refined(profile) && (n.replicas > 1 || n.config.cs2 !== undefined);
    let latF: PValue;
    if (!c.onPath) latF = na("ms", p.nodes.some((x) => x.type.trait === "buffer") ? "not on the request path: delay is reported as queue lag" : "not on the request path: no request waits for this component");
    else if (c.latency === null) latF = stateFig("SATURATED", "ms", n.type.latencyLaw === "queueing" ? "B ÷ (1 − u): stored utilisation.served ≥ 100%" : "B until the limit: stored utilisation.served ≥ 100%", runId, { nodeId: id, formulaId: n.type.latencyLaw === "queueing" ? "F-LAT-01" : "F-LAT-02", inputs: { B: c.B } });
    else latF = pv(store(c.latency), "ms", !limited ? "B (no capacity limit)" : n.type.latencyLaw === "queueing" ? (shared ? `B + ErlangC × B ÷ (c(1 − u)) × (1 + cs²) ÷ 2${primaryShare(n.type, c.loads) > 0 ? ", with c = 1 for the writes, which only the primary takes" : ""} (approximate)` : "B ÷ (1 − u)") : "B (flat until limit)",
      { B: c.B, u: store(c.b.served, 6) }, c.Bsource, runId, { nodeId: id, formulaId: n.type.latencyLaw === "queueing" ? "F-LAT-01" : "F-LAT-02", approximate: shared && limited && n.type.latencyLaw === "queueing" });
    put(`${pre}.latency`, latF);

    // cost
    const reqF = put(`${pre}.requests.month`, pv(store(c.cost.requestsMonth, 0), "requests_per_month", "load.normal × 3,600 × (Hn + m × Hp)", { Hn: store(w.Hn, 6), Hp: store(w.Hp, 6), m: w.m }, "F-COST-01", runId, { nodeId: id, formulaId: "F-COST-01" }));
    const nrF = put(`${pre}.replicas.normal`, pv(c.cost.normalReplicas, "count", "smallest k with stored utilisation at the normal rate ≤ target", {}, "F-COST-02", runId, { nodeId: id, formulaId: "F-COST-02" }));
    for (const comp of c.cost.components) {
      const v = w.prov === "always" ? comp.always : comp.duringPeak;
      const row = priceFor(comp.priceId, profile)!;
      const fig = put(`${pre}.cost.${comp.component}`, pv(v, "usd_per_month", comp.formula, comp.inputs, priceSrc(row), runId, { nodeId: id, sourceUrl: priceRowUrl(comp.priceId) ?? n.type.referenceUrl, formulaId: "F-COST-02..06" }));
      costLines.push({ id: `${id}.${comp.component}`, nodeId: id, priceId: comp.priceId, description: `${label(n)}: ${profile === "production" ? comp.component.replace(/[_.]/g, " ").replace("cpu", "CPU") : comp.component} (${row.component} ${row.size})`, quantity: w.prov === "always" ? comp.qtyAlways : comp.qtyPeak, unit: comp.unit, unitPrice: comp.unitPrice, cost: fig, costAlways: comp.always, costDuringPeak: comp.duringPeak });
    }
    const nodeCostV = modeCost(c.cost, w);
    const costF = put(`${pre}.cost`, pv(nodeCostV, "usd_per_month", "sum of the node's rounded cost components", Object.fromEntries(c.cost.components.map((x) => [x.component, w.prov === "always" ? x.always : x.duringPeak])), "F-COST-08", runId, { nodeId: id, formulaId: "F-COST-08" }));
    totalAlways = totalAlways.plus(c.cost.always);
    totalPeak = totalPeak.plus(c.cost.duringPeak);

    const ch: ChannelLoad = { readSync: store(L.rs), writeSync: store(L.ws), readBuffered: store(L.rb), writeBuffered: store(L.wb) };
    const lp: Load = { read: store(L.rs + L.rb), write: store(L.ws + L.wb) };
    const flags = [...c.flags];
    if (p.disconnected.has(id)) flags.push("disconnected");
    if (!p.reached.has(id) && !p.disconnected.has(id)) flags.push("unreachable");
    let bindingNote: string | undefined;
    if (limited && n.type.replica && (L.ws + L.wb) / (c.k.C as number) * 100 > w.t) bindingNote = "Write-bound: replicas add read capacity only, and the writes alone are above the target on this tier.";
    nodeResults.push({
      nodeId: id, type: n.type.id, label: n.label, tierId: n.tierId, replicas: n.replicas, trait: n.type.trait, latencyLaw: n.type.latencyLaw,
      onRequestPath: c.onPath, reached: p.reached.has(id), channels: ch, loadPeak: lp, loadNormal: { read: store(lp.read / w.m), write: store(lp.write / w.m) },
      totalRps, capacity: limited ? capFig : null, ceiling: limited ? ceilFig : null,
      utilisation: limited ? uAll : null, utilisationSync: limited ? uSync : null, utilisationBuffered: limited ? uBuf : null, utilisationNormal: limited ? uNorm : null, utilisationServed: limited ? uServed : null,
      health, healthBasis: basis, backlog, drainMinutes: drainF, lag, latency: latF, monthlyCost: costF, costAlways: c.cost.always, costDuringPeak: c.cost.duringPeak,
      normalReplicas: nrF, requestsMonth: reqF, flags, bindingNote,
    });
  }

  // cost-only line items
  for (const [i, li] of (arch.lineItems ?? []).entries()) {
    const row = priceFor(li.priceId, profile);
    if (!row) { p.issues.push({ severity: "warning", code: "UNKNOWN_LINE_ITEM", message: `Line item ${li.priceId} has a price in the production profile only, so this total leaves it out.` }); continue; }
    const v = cents(new Decimal(row.price).mul(li.quantity));
    const fig = put(`lineitem.${i}.cost`, pv(v, "usd_per_month", "price × quantity", { price: Number(row.price), quantity: li.quantity }, priceSrc(row), runId, { sourceUrl: priceRowUrl(row.id) }));
    costLines.push({ id: `lineitem.${i}`, priceId: row.id, description: `${row.component} ${row.size}${li.note ? ` (${li.note})` : ""}`, quantity: li.quantity, unit: row.per, unitPrice: Number(row.price), cost: fig, costAlways: v, costDuringPeak: v });
    totalAlways = totalAlways.plus(v);
    totalPeak = totalPeak.plus(v);
  }

  // edges
  const edgeResults: EdgeResult[] = p.edges.map((e) => {
    const s = edgeShares.get(e.id)!;
    const l = toLoads(s, w.peak);
    const rps = put(`edge.${e.id}.load`, pv(store(l.rs + l.ws + l.rb + l.wb), "rps", "peak × (sum of the edge's four shares) ÷ 100", {}, "F-LOAD-03", runId));
    return { from: e.from, to: e.to, key: e.id, rps, load: { read: store(l.rs + l.rb), write: store(l.ws + l.wb) }, mode: e.mode, traffic: e.traffic, ratio: e.ratio, live: liveEdge(e), backEdge: e.back };
  });

  // transfer (F-COST-07)
  let transfer: EngineResult["transfer"];
  const sys = systemCosts([...calc.values()].map((c) => ({ type: c.n.type, loads: c.loads })), p.edges, edgeShares, (id) => p.byId.get(id)!.type, w, profile);
  if (w.transfer) {
    const { cdnGb, outGb: gb, outCost: tc } = sys;
    const row = getPrice(STANDARD.transferPriceKey)!;
    transfer = {
      gb: put("total.transfer.gb", pv(store(gb), "gb_per_month", cdnGb > 0 ? "rps × r ÷ 100 × 3,600 × (Hn + m × Hp) × payloadKb ÷ 1,000,000 − GB already billed as CDN egress" : "rps × r ÷ 100 × 3,600 × (Hn + m × Hp) × payloadKb ÷ 1,000,000", { rps: w.rps, r: w.r, payloadKb: w.payloadKb, ...(cdnGb > 0 ? { cdnGb: store(cdnGb, 6) } : {}) }, "F-COST-07", runId, { formulaId: "F-COST-07" })),
      cost: put("total.cost.transfer", pv(tc, "usd_per_month", profile === "production" ? "sum of the data-sent-out volume bands" : "total.transfer.gb × price per GB", profile === "production" ? Object.fromEntries(sys.out.map((c) => [c.component, c.always])) : { price: Number(row.price) }, profile === "production" ? AWS_PRICES_VERSION : `${chartSrc}, row ${row.id} (data sent out)`, runId, { formulaId: "F-COST-07", sourceUrl: priceRowUrl(row.id) })),
    };
    if (profile !== "production") costLines.push({ id: "system.data_out", priceId: row.id, description: "Data sent out", quantity: store(gb), unit: "GB", unitPrice: Number(row.price), cost: transfer.cost, costAlways: tc, costDuringPeak: tc });
    totalAlways = totalAlways.plus(tc);
    totalPeak = totalPeak.plus(tc);
  } else {
    put("total.transfer.gb", stateFig("NOT_APPLICABLE", "gb_per_month", "data sent out is switched off", runId));
    put("total.cost.transfer", stateFig("NOT_APPLICABLE", "usd_per_month", "data sent out is switched off", runId));
  }
  // production: data sent out by volume band and traffic between zones are cost lines of the design as a whole
  let crossZone: EngineResult["crossZone"];
  if (profile === "production") {
    for (const c of [...sys.out, ...(sys.zone ? [sys.zone] : [])]) {
      const row = priceFor(c.priceId, profile)!;
      const fig = put(`system.${c.component}.cost`, pv(c.always, "usd_per_month", c.formula, c.inputs, priceSrc(row), runId, { sourceUrl: priceRowUrl(row.id) }));
      costLines.push({ id: `system.${c.component}`, priceId: c.priceId, description: `${row.component}: ${row.size}`, quantity: c.qtyAlways, unit: c.unit, unitPrice: c.unitPrice, cost: fig, costAlways: c.always, costDuringPeak: c.duringPeak });
    }
    const zoneRow = priceFor("zone.transfer", profile)!;
    crossZone = {
      gb: put("total.cross_zone.gb", pv(store(sys.zoneGb), "gb_per_month", "Σ over connections of GB carried × share crossing zones × billed sides", { share: PRODUCTION.crossZoneShare.value }, PRODUCTION.crossZoneShare.source, runId)),
      cost: put("total.cost.cross_zone", pv(sys.zoneCost, "usd_per_month", "total.cross_zone.gb × price per GB", { price: Number(zoneRow.price) }, priceSrc(zoneRow), runId, { sourceUrl: priceRowUrl(zoneRow.id) })),
    };
    totalAlways = totalAlways.plus(sys.zoneCost);
    totalPeak = totalPeak.plus(sys.zoneCost);
  }
  const tA = cents(totalAlways), tP = cents(totalPeak);
  const costInputs = Object.fromEntries(nodeResults.map((r) => [r.nodeId, r.monthlyCost.value as number]));
  const wholeDesign = profile === "production" ? "data sent out and traffic between zones" : "data sent out";
  const costAlways = put("total.cost.always", pv(tA, "usd_per_month", `sum of node costs (+ ${wholeDesign}), billed all month`, costInputs, "F-COST-08", runId, { formulaId: "F-COST-08" }));
  const costDuringPeak = put("total.cost.during_peak", pv(tP, "usd_per_month", `sum of node costs (+ ${wholeDesign}), extra capacity only during peaks`, costInputs, "F-COST-08", runId, { formulaId: "F-COST-08" }));
  const total = put("total.cost", pv(w.prov === "always" ? tA : tP, "usd_per_month", `sum of every component's monthly cost (+ ${wholeDesign}), ${w.prov === "always" ? "billed all month" : "extra capacity only during peaks"}`, costInputs, "F-COST-08", runId, { formulaId: "F-COST-08" }));

  const pathInputs: Record<string, number | string> = {};
  for (const id of criticalPath) { const lv = calc.get(id)!.latency; if (lv !== null) pathInputs[`node.${id}.latency`] = store(lv); }
  const worstF = put("path.worst.latency", anySat || worst === null
    ? stateFig(anySat ? "SATURATED" : "NOT_APPLICABLE", "ms", "largest pathLatency over entry points", runId, { formulaId: "F-LAT-03" })
    : pv(store(worst), "ms", "largest over entry points of the sum of latencies along the slowest sync path", pathInputs, "F-LAT-03", runId, { formulaId: "F-LAT-03" }));
  const expF = put("path.expected.latency", anySat
    ? stateFig("SATURATED", "ms", "sum over request-path nodes of load.sync ÷ peak × latency", runId, { formulaId: "F-LAT-04" })
    : pv(store(expected), "ms", "sum over request-path nodes of load.sync ÷ peak × latency", {}, "F-LAT-04", runId, { formulaId: "F-LAT-04" }));
  // p95 / p99 from an exponential sum along the worst path (approximate)
  const pct = (q: number): PValue => {
    if (!isOk(worstF)) return { ...worstF, id: undefined };
    const ms = criticalPath.map((id) => calc.get(id)!.latency as number);
    const key = q === 0.95 ? "p95" : "p99", usual = EXPONENTIAL[key];
    // production: a part whose percentile was measured uses its own multiple of the mean in place of the exponential one
    const seen = criticalPath.map((id) => (profile === "production" ? p.byId.get(id)!.config.observedLatency?.[key] : undefined));
    if (seen.some((x) => x !== undefined)) {
      const v = pathPercentile(worst as number, ms, usual, seen);
      return pv(store(v), "ms", `mean + √Σ ((${key} ÷ mean − 1) × latency)² along the worst path`, Object.fromEntries(criticalPath.map((id, i) => [`node.${id}.${key}_ratio`, store(seen[i] ?? usual)])), "Measured percentiles, exponential where none was measured", runId, { approximate: true });
    }
    const v = pathPercentile(worst as number, ms, usual, []);
    return pv(store(v), "ms", `mean + (ln(1/(1 − ${q})) − 1) × √Σ latency² along the worst path`, {}, "Exponential-sum approximation", runId, { approximate: true });
  };
  const budgetShare = criticalPath.map((id) => { const ms = calc.get(id)!.latency ?? 0; return { nodeId: id, ms: store(ms), share: worst ? store(ms / worst, 4) : 0 }; });

  // AWS limits: a function runs for its own time plus that of everything it waits for
  const limits: LimitUse[] | undefined = profile !== "production" ? undefined
    : awsLimits(arch, p, (id) => calc.get(id)!.loads, (id) => { const c = calc.get(id)!; return c.onPath ? pathLat.get(id) ?? null : c.B; }).map((l): LimitUse => {
      const used = store(l.used, l.unit === "gbps" ? 4 : 2);
      const fig = put(`limit.${l.id}`, pv(used, l.unit, l.formula, l.inputs, AWS_PRICES_VERSION, runId, { sourceUrl: l.url }));
      put(`limit.${l.id}.max`, pv(l.limit, l.unit, l.quota && arch.quotas?.[l.quota] !== undefined ? "quota entered in the design" : "AWS limit", {}, "AWS documentation, read 2026-12-23", runId, { sourceUrl: l.url }));
      return { id: l.id, nodeIds: l.nodeIds, label: l.label, used: fig, limit: l.limit, unit: l.unit, usedPct: store((used / l.limit) * 100), passed: used <= l.limit, statement: l.statement, sizeIndependent: l.sizeIndependent, ...(l.quota ? { quota: l.quota } : {}), sourceUrl: l.url };
    });
  if (limits) p.issues.push(...awsWarnings(p, (id) => calc.get(id)!.loads, (id) => { const c = calc.get(id)!.cost; return w.prov === "during_peak" && c.scalesForPeak && c.normalReplicas < p.byId.get(id)!.replicas; }, (id) => { const c = calc.get(id)!; return c.onPath && c.k.C !== null && c.n.type.latencyLaw === "queueing" ? c.b.servedPct : 0; }));

  // Step 8: checks
  const limitedNodes = nodeResults.filter((r) => r.utilisationSync && isOk(r.utilisationSync));
  // check messages name a part by its label and id ("Orders API (orders)")
  const who = (r: NodeResult) => (r.label && r.label !== r.nodeId ? `${r.label} (${r.nodeId})` : r.nodeId);
  let maxU: NodeResult | null = null;
  for (const r of limitedNodes) if (!maxU || (r.utilisationSync!.value as number) > (maxU.utilisationSync!.value as number)) maxU = r;
  const maxUv = maxU ? (maxU.utilisationSync!.value as number) : 0;
  put("check.capacity.max_utilisation", pv(maxUv, PCT, "largest stored utilisation.sync", maxU ? { node: maxU.nodeId } : {}, "F-CHECK-01", runId, { formulaId: "F-CHECK-01", nodeId: maxU?.nodeId }));
  // nothing is connected, so nothing serves the requests; and at exactly 100% (possible only when the target is 100%)
  // the queue of waiting requests has no end
  const unserved = p.entries.length === 0 && w.peak > 0;
  const full = maxUv <= w.t ? limitedNodes.find((r) => r.onRequestPath && r.latency.state === "SATURATED") : undefined;
  const over = limitedNodes.filter((r) => r !== maxU && (r.utilisationSync!.value as number) > w.t).sort((a, b) => (b.utilisationSync!.value as number) - (a.utilisationSync!.value as number));
  const alsoOver = over.length ? ` Also above it: ${over.slice(0, 6).map((r) => `${who(r)} at ${fmtNum(r.utilisationSync!.value as number)}%`).join(", ")}${over.length > 6 ? ` and ${over.length - 6} more` : ""}.` : "";
  const capOk = maxUv <= w.t && !unserved && !full;
  const checks: Check[] = [];
  checks.push({ id: "capacity", passed: capOk, state: "OK", limiting: capOk ? null : unserved ? { figure: "input.peak_rate", value: w.peak, limit: 0 } : { nodeId: (full ?? maxU)!.nodeId, figure: `node.${(full ?? maxU)!.nodeId}.utilisation.sync`, value: (full ?? maxU)!.utilisationSync!.value, limit: w.t },
    message: unserved ? `No component is connected, so nothing serves the ${fmtNum(w.peak)} requests a second.` : full ? `${who(full)} works at its full capacity, so requests wait without end.` : capOk ? `Every component's utilisation is at or below ${w.t}%.` : `${who(maxU!)} works at ${fmtNum(maxUv)}% of its capacity for requests that must be served at once, above the ${w.t}% target.${alsoOver}` });

  const buffered = nodeResults.filter((r) => r.drainMinutes);
  let drainCheck: Check;
  if (buffered.length === 0) {
    drainCheck = { id: "drain", passed: true, state: "NOT_APPLICABLE", limiting: null, message: "No component has queued load." };
    put("check.drain.max_minutes", stateFig("NOT_APPLICABLE", "minutes", "no buffered load", runId, { formulaId: "F-CHECK-02" }));
  } else {
    const never = buffered.find((r) => r.drainMinutes!.state === "NEVER_DRAINS");
    let worstD: NodeResult | null = null;
    for (const r of buffered) if (isOk(r.drainMinutes) && (!worstD || (r.drainMinutes!.value as number) > (worstD.drainMinutes!.value as number))) worstD = r;
    const maxD = worstD ? (worstD.drainMinutes!.value as number) : 0;
    if (never) put("check.drain.max_minutes", stateFig("NEVER_DRAINS", "minutes", "a node never clears its backlog", runId, { formulaId: "F-CHECK-02", nodeId: never.nodeId }));
    else put("check.drain.max_minutes", pv(maxD, "minutes", "largest stored drain.minutes", worstD ? { node: worstD.nodeId } : {}, "F-CHECK-02", runId, { formulaId: "F-CHECK-02", nodeId: worstD?.nodeId }));
    const ok = !never && maxD <= w.completionWindowMin;
    const lim = never ?? worstD;
    drainCheck = { id: "drain", passed: ok, state: "OK", limiting: ok || !lim ? null : { nodeId: lim.nodeId, figure: `node.${lim.nodeId}.drain.minutes`, value: never ? null : maxD, limit: w.completionWindowMin },
      message: ok ? `Every backlog clears within the ${w.completionWindowMin}-minute completion window.` : never ? calc.get(never.nodeId)!.b.un < w.ucap && w.Hn > 0 ? `${who(never)} does not clear its backlog before the next peak, so the backlog grows with every peak.` : `${who(never)} never clears its backlog.` : `${who(worstD!)} needs ${fmtNum(maxD)} minutes to clear its backlog, more than the ${w.completionWindowMin}-minute window.` };
  }
  checks.push(drainCheck);

  const totalV = total.value as number;
  let budgetCheck: Check;
  if (w.budget === null) {
    budgetCheck = { id: "budget", passed: true, state: "NOT_APPLICABLE", limiting: null, message: "No budget is set." };
    put("check.budget.headroom", stateFig("NOT_APPLICABLE", "usd_per_month", "no budget", runId));
  } else {
    const ok = totalV <= w.budget;
    put("check.budget.headroom", pv(cents(new Decimal(w.budget).minus(totalV)), "usd_per_month", "budget − total.cost", { budget: w.budget, total: totalV }, "F-CHECK-03", runId, { formulaId: "F-CHECK-03" }));
    budgetCheck = { id: "budget", passed: ok, state: "OK", limiting: ok ? null : { figure: "total.cost", value: totalV, limit: w.budget }, message: ok ? `The total cost ${fmtUsd(totalV)} is within the ${fmtUsd(w.budget)} budget.` : `The total cost ${fmtUsd(totalV)} is above the ${fmtUsd(w.budget)} budget, by ${fmtUsd(cents(new Decimal(totalV).minus(w.budget)))}.` };
  }
  checks.push(budgetCheck);

  let latCheck: Check;
  if (w.maxLatency === null) {
    latCheck = { id: "latency", passed: true, state: "NOT_APPLICABLE", limiting: null, message: "No latency limit is set." };
    put("check.latency.headroom", stateFig("NOT_APPLICABLE", "ms", "no latency limit", runId));
  } else if (worstF.state === "NOT_APPLICABLE") {
    latCheck = { id: "latency", passed: true, state: "NOT_APPLICABLE", limiting: null, message: "No component is on the path of a request, so there is no latency to check." };
    put("check.latency.headroom", stateFig("NOT_APPLICABLE", "ms", "no component on the request path", runId));
  } else {
    // the mean unless the design asks for a percentile
    const stat = w.latencyStat, figure = stat === "mean" ? "path.worst.latency" : `path.worst.${stat}`;
    const used = stat === "mean" ? worstF : put(figure, pct(stat === "p95" ? 0.95 : 0.99));
    const of = stat === "mean" ? "The worst path" : `The ${stat === "p95" ? "95th" : "99th"} percentile of the worst path`;
    const ok = isOk(used) && (used.value as number) <= w.maxLatency;
    if (isOk(used)) put("check.latency.headroom", pv(store(w.maxLatency - (used.value as number)), "ms", `limit − ${figure}`, {}, "F-CHECK-04", runId, { formulaId: "F-CHECK-04" }));
    else put("check.latency.headroom", stateFig("SATURATED", "ms", "the worst path is saturated", runId));
    latCheck = { id: "latency", passed: ok, state: "OK", limiting: ok ? null : { figure, value: used.value, limit: w.maxLatency },
      message: ok ? `${of} is within the ${w.maxLatency} ms limit.` : used.state === "SATURATED" ? "The worst path is overloaded, so its latency has no limit." : `${of} ${fmtNum(used.value as number)} ms is above the ${fmtNum(w.maxLatency)} ms limit.` };
  }
  checks.push(latCheck);

  if (limits) {
    const over = limits.find((l) => !l.passed);
    checks.push({ id: "limits", passed: !over, state: limits.length ? "OK" : "NOT_APPLICABLE", limiting: over ? { nodeId: over.nodeIds[0], figure: `limit.${over.id}`, value: over.used.value, limit: over.limit } : null,
      message: over ? over.statement : limits.length ? "Peak traffic stays within the AWS limits." : "No component has an AWS limit to check." });
  }

  const result: EngineResult = {
    runId, runHash, resultDigest: "", engineVersion: ENGINE_VERSION, modelVersion: modelVersion(profile), profile,
    priceBookVersion: priceBookOf(arch), capacityModelVersion: arch.capacityModelVersion,
    issues: p.issues, nodes: nodeResults, edges: edgeResults, costLines, monthlyCost: total, costAlways, costDuringPeak, transfer, ...(crossZone ? { crossZone } : {}),
    latency: { mean: worstF, expected: expF, p95: pct(0.95), p99: pct(0.99), criticalPath, budgetShare },
    checks, ...(limits ? { limits } : {}), verdict: "INFEASIBLE",
    feasibility: {
      utilisationOk: capOk, drainOk: drainCheck.passed, latencyOk: latCheck.passed, budgetOk: budgetCheck.passed,
      reasons: checks.filter((c) => !c.passed).map((c) => c.message),
      bindingNodeIds: [...new Set(checks.filter((c) => !c.passed && c.limiting?.nodeId).map((c) => c.limiting!.nodeId!))],
      peakRps: figures["input.peak_rate"], latencyUsed: worstF,
    },
    reliability: { availability: pv(1, "ratio", "", {}, "", runId), spofNodeIds: [], resilient: null, resilienceNotes: [], noisyNeighbourNodeIds: [] },
    figures,
    selfChecks: selfChecks(p, calc, edgeShares, nodeResults, tA, tP, (transfer?.cost.value ?? 0) + (crossZone?.cost.value ?? 0), arch),
  };
  // inputs within their own limits can still multiply past what a figure can hold (a hundred calls of a thousand each):
  // such a design gets no verdict, because nothing true can be said of it
  const lost = Object.entries(figures).find(([, f]) => f.value !== null && (!Number.isFinite(f.value) || Math.abs(f.value) > (f.unit === "usd_per_month" ? MAX_USD : MAX_FIGURE)));
  if (lost) {
    const at = p.byId.get(/^node\.([^.]+)\./.exec(lost[0])?.[1] ?? "");
    p.issues.push({ severity: "error", code: "FIGURE_OUT_OF_RANGE", message: `The figures of this design grow too large to calculate${at ? `, first at ${label(at)}` : ""}.`, ...(at ? { nodeId: at.id } : {}), fix: "Lower the calls per request on the connections, or the traffic." });
    return invalidResult(arch, p, runId, runHash);
  }
  const coreOk = checks.every((c) => c.passed);
  // requireN1 makes resilience part of the verdict, so the lose-one-replica pass always runs then, even when the
  // caller asked to skip it (the Sizer, sensitivity and the Architect): skipping it would report every design as
  // "not RESILIENT". A failure-scenario run (inside that pass) never recurses.
  const relOpts = w.requireN1 && !opts.failure ? { ...opts, skipReliability: false } : opts;
  result.reliability = yield* reliability(p, arch, result, relOpts, runId);
  // a design that is too full or too slow with every copy fails with one lost as well: that says nothing about the part
  const fits = result.feasibility.utilisationOk && result.feasibility.latencyOk && result.feasibility.drainOk, frail = result.reliability.fragileNodeIds;
  if (frail && !fits) result.reliability.fragileNodeIds = frail.filter((id) => p.byId.get(id)!.replicas === 1);
  const resilientOk = !w.requireN1 || result.reliability.resilient === true;
  if (w.requireN1 && result.reliability.resilient !== true && coreOk) result.feasibility.reasons.push("not RESILIENT (requireN1 is on)");
  result.verdict = coreOk && resilientOk ? "FEASIBLE" : "INFEASIBLE";
  // the bill between peaks is for fewer copies, chosen by how full they are: say so when those would be too slow
  if (!opts.skipDigest && !opts.failure && result.verdict === "FEASIBLE" && w.prov === "during_peak" && w.m > 1 && w.maxLatency !== null) {
    const fewer = nodeResults.filter((r) => calc.get(r.nodeId)!.cost.scalesForPeak && calc.get(r.nodeId)!.cost.normalReplicas < p.byId.get(r.nodeId)!.replicas);
    const quiet = fewer.length ? runEngine({ ...arch, workload: { ...arch.workload, peakMultiplier: 1 }, constraints: { ...arch.constraints, requireN1: false },
      nodes: arch.nodes.map((n) => { const f = fewer.find((r) => r.nodeId === n.id); if (!f) return n; const { readReplicas: _rr, ...config } = n.config ?? {}; return { ...n, config, tier: { ...n.tier, replicas: calc.get(n.id)!.cost.normalReplicas } }; }) }, { failure: true, skipReliability: true, skipDigest: true }) : null;
    const slow = quiet?.checks.find((c) => c.id === "latency" && !c.passed && c.limiting);
    if (slow) p.issues.push({ severity: "warning", code: "SLOW_BETWEEN_PEAKS", message: `Between peaks the total counts fewer replicas of ${fewer.map(who).join(", ")}, and those would miss the latency limit: ${slow.limiting!.value === null ? "requests would wait without end" : `${fmtNum(slow.limiting!.value)} ms against ${fmtNum(w.maxLatency)} ms`}.`,
      fix: `Keep the peak capacity all month (Traffic, billing), which costs ${fmtUsd(result.costAlways.value as number)}.` });
  }
  const kept = !opts.skipDigest && !opts.failure && w.prov === "during_peak" && w.m > 1 ? nodeResults.filter((r) => calc.get(r.nodeId)!.cost.scalesForPeak && calc.get(r.nodeId)!.cost.normalReplicas < p.byId.get(r.nodeId)!.replicas) : [];
  if (kept.length && !p.issues.some((i) => i.code === "SLOW_BETWEEN_PEAKS") && result.costAlways.value !== null)
    p.issues.push({ severity: "info", code: "FEWER_COPIES_BETWEEN_PEAKS", message: `The total counts all replicas of ${kept.map(who).join(", ")} during peaks only, and fewer between them. It can therefore be lower than the same design's total without peaks. With every replica on all month it is ${fmtUsd(result.costAlways.value)}.`, fix: "Nothing to fix. To keep every replica all month, change the billing under Traffic." });
  if (!opts.skipDigest) {
    result.resultDigest = sha256Hex(canonicalJSON({
      verdict: result.verdict,
      health: Object.fromEntries(nodeResults.map((r) => [r.nodeId, r.health])),
      figures: Object.fromEntries(Object.entries(figures).map(([k, f]) => [k, [f.value, f.state ?? "OK"]])),
      diagnostics: p.issues.map((i) => [i.code, i.nodeId ?? i.edgeId ?? ""]),
    }));
  }
  return result;
}

function selfChecks(p: Prepared, calc: Map<string, NodeCalc>, edgeShares: Map<string, Loads>, nodes: NodeResult[], tA: number, tP: number, transfer: number, arch: Architecture): EngineResult["selfChecks"] {
  const notes: string[] = [];
  // load balance: the entries together receive all the traffic, and every other node's load is what its edges deliver
  let ok = true;
  const entryShare = p.entries.reduce((s, id) => { const x = calc.get(id)!.shares; return s + x.rs + x.ws; }, 0);
  if (p.entries.length && Math.abs(entryShare - 100) > 1e-6) { ok = false; notes.push(`Entry shares sum to ${entryShare}, not 100.`); }
  for (const n of p.nodes) {
    if (p.entries.includes(n.id)) continue;
    const got = p.inc.get(n.id)!.filter((e) => !e.back).reduce((s, e) => s + shareSum(edgeShares.get(e.id)!), 0);
    const has = shareSum(calc.get(n.id)!.shares);
    if (Math.abs(got - has) > 1e-6 * Math.max(1, has)) { ok = false; notes.push(`${n.id} carries ${has}% of the traffic but its edges deliver ${got}%.`); }
  }
  const sumNodes = cents(nodes.reduce((s, r) => s.plus(r.monthlyCost.value as number), new Decimal(0)).plus(transfer).plus((arch.lineItems ?? []).reduce((s, li) => { const row = priceFor(li.priceId, arch.profile); return row ? s.plus(cents(new Decimal(row.price).mul(li.quantity))) : s; }, new Decimal(0))));
  const want = p.w.prov === "always" ? tA : tP;
  const costsSum = Math.abs(sumNodes - want) < 0.005;
  if (!costsSum) notes.push(`Node costs sum to ${sumNodes}, total is ${want}.`);
  return { loadBalance: ok, costsSum, notes };
}

/** Above this many parts, the lose-one-copy pass stops after MAX_LOSS_NOTES failing parts: the answer is known by then. */
const LARGE_DESIGN = 60;
const MAX_LOSS_NOTES = 10;

function* reliability(p: Prepared, arch: Architecture, res: EngineResult, opts: RunOptions, runId: string): Work<EngineResult["reliability"]> {
  const reach = new Set(res.nodes.filter((n) => n.onRequestPath).map((n) => n.nodeId));
  const ids = [...reach].sort(cmpStr);
  let a = 1;
  const inputs: Record<string, number | string> = {};
  const spof: string[] = [];
  const managed = (n: NNode) => n.type.capacity === "elastic" || !!n.type.managedRedundancy;
  // a standby counts only where it is billed; see MULTI_AZ_IGNORED in prepare
  const multiAZOf = (n: NNode) => hasStandby(n.type, n.config, res.profile);
  for (const id of ids) {
    const n = p.byId.get(id)!;
    let an = n.type.availability;
    if (!managed(n)) {
      const k = Math.max(1, Math.min(n.replicas, n.config.azCount ?? (res.profile === "production" ? PRODUCTION.zones.value : 1)));
      const kk = multiAZOf(n) ? Math.max(k, 2) : k;
      an = 1 - Math.pow(1 - an, kk);
      if (n.replicas === 1 && !multiAZOf(n)) spof.push(id);
    }
    inputs[id] = store(an, 6);
    a *= an;
  }
  // never rounded up to certainty
  if (a < 1) a = Math.min(a, 0.999999);
  for (const n of p.nodes) if (!reach.has(n.id) && !managed(n) && n.replicas === 1 && n.type.stateful && p.reached.has(n.id)) spof.push(n.id);
  const notes: string[] = [], said = new Map<string, string>();
  let resilient: boolean | null = null;
  if (!opts.skipReliability && !opts.failure) {
    resilient = true;
    const several: NNode[] = [];
    for (const n of p.nodes) {
      if (managed(n) || !p.reached.has(n.id)) continue;
      if (n.replicas > 1) several.push(n);
      else if (!multiAZOf(n)) { resilient = false; said.set(n.id, `${label(n)} has a single replica: losing it takes the tier down (single point of failure).`); }
    }
    /** the design with one copy lost from each of these parts, or null when it still passes */
    const losing = (parts: NNode[]): EngineResult | null => {
      const less = new Map(parts.map((n) => [n.id, n.replicas - 1]));
      // drop the older readReplicas setting too, or prepare would expand replicas = 1 back to 1 + readReplicas
      const degraded: Architecture = { ...arch, nodes: arch.nodes.map((x) => { const left = less.get(x.id); if (left === undefined) return x; const { readReplicas: _rr, ...config } = x.config ?? {}; return { ...x, config, tier: { ...x.tier, replicas: left } }; }) };
      const r = runEngine(degraded, { failure: true, skipReliability: true, skipDigest: true });
      return r.feasibility.utilisationOk && r.feasibility.latencyOk && r.feasibility.drainOk ? null : r;
    };
    // Fewer copies never make a part faster or able to carry more. So when a group passes with a copy lost from every
    // part at once, each of them passes on its own, and only a group that fails is halved.
    let found = 0;
    const cap = opts.firstLoss ? 1 : p.nodes.length > LARGE_DESIGN ? MAX_LOSS_NOTES : Infinity;
    const search = function* (parts: NNode[]): Work<void> {
      if (!parts.length || found >= cap) return;
      yield;
      const r = losing(parts);
      if (!r) return;
      if (parts.length === 1) {
        found++;
        said.set(parts[0].id, `Losing one replica of ${label(parts[0])} fails a check: ${r.feasibility.reasons.filter((x) => !x.includes("budget")).map((x) => x.replace(/\.$/, "")).join("; ")}.`);
        return;
      }
      const half = parts.length >> 1;
      yield* search(parts.slice(0, half)); yield* search(parts.slice(half));
    };
    if (!(opts.firstLoss && resilient === false)) yield* search(several);
    if (found) resilient = false;
    for (const n of p.nodes) { const t = said.get(n.id); if (t) notes.push(t); }
    if (found >= cap) notes.push(`The first ${cap} components that fail this way are listed; the design is large, so the others were not tried.`);
    if (resilient) notes.push("Every component stays within its capacity, backlog and latency limits after losing one replica, with the extra load of retries counted.");
  }
  const noisy = arch.multiTenant ? p.nodes.filter((n) => (n.type.role === "datastore" || n.type.role === "compute") && !n.config.perTenantRateLimit).map((n) => n.id) : [];
  // nothing serves the traffic: there is no route whose availability could be given
  const avail = !ids.length ? stateFig("NOT_APPLICABLE", "ratio", "no component is on a request path", runId) : pv(store(a, 6), "ratio", "Π over request-path nodes of (1 − (1 − A)^k), k = replicas across distinct AZs (azCount)", inputs, "AWS SLA figures used as availability estimates; independent failures assumed (v1 extra)", runId, { approximate: true });
  return { availability: avail, spofNodeIds: [...new Set(spof)].sort(cmpStr), resilient, resilienceNotes: notes, ...(said.size ? { fragileNodeIds: p.nodes.filter((n) => said.has(n.id)).map((n) => n.id) } : {}), noisyNeighbourNodeIds: noisy };
}

export { tierName };
export type { Health, CheckId };
