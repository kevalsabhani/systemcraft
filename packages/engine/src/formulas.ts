// Per-node formulas (Steps 4 to 7). One node, one option (tier, replicas), its four loads and
// the workload in; capacity, burst, latency and cost out. The engine and the Sizer call the same functions,
// so their stored values cannot disagree.
import { WORK, vcpusOf, AWS_LIMITS, TIER_SPECS, getPrice, priceFor, pricingRules, ADVANCED, STANDARD, PRODUCTION, PRODUCTION_TYPES, BURSTABLE, EGRESS_BANDS, type Band, type ComponentType, type PriceRow } from "@systemcraft/knowledge";
import type { Profile } from "@systemcraft/shared";
import type { NEdge, NNode, NWorkload } from "./model";
import { store, cents, Decimal, ceilSafe } from "./util";

/** The advanced refinements also hold in production, which adds the charges the chart leaves out. */
export const refined = (p: Profile): boolean => p === "advanced" || p === "production";

/** Is a second copy in another zone billed (and so counted as redundancy) for this part? */
export function hasStandby(type: ComponentType, cfg: NNode["config"], profile: Profile): boolean {
  if (profile === "production") return cfg.multiAZ !== false && PRODUCTION_TYPES[type.id]?.standby !== undefined;
  return profile === "advanced" && !!cfg.multiAZ && type.stateful && type.capacity === "chart_tier";
}

export interface Loads { rs: number; ws: number; rb: number; wb: number }
export const ZERO_LOADS: Loads = { rs: 0, ws: 0, rb: 0, wb: 0 };
export const loadTotal = (l: Loads) => l.rs + l.ws + l.rb + l.wb;

export interface Caps {
  /** capacity of the tier, per replica; null = no capacity limit */
  C: number | null;
  /** capacity of one read replica */
  Cr: number;
  capR: number;
  capW: number;
  capacity: number;
  source: string;
}

/** CPU milliseconds that a described piece of work takes. */
export function workCpuMs(kind: "cpu" | "database", w: NNode["config"]["work"]): number {
  return (w?.cpuMs ?? 0) + (kind === "database" ? (w?.reads ?? 0) * WORK.readMs.value + (w?.writes ?? 0) * WORK.writeMs.value : 0);
}
/** Requests a second that `cpus` vCPUs can serve at `ms` of CPU each. */
export const cpuCapacity = (cpus: number, ms: number) => (cpus * 1000) / ms;

/** production: CPU milliseconds of one request, when the design says what a request does here. */
export function workMs(type: ComponentType, cfg: NNode["config"]): number | null {
  const kind = PRODUCTION_TYPES[type.id]?.work, w = cfg.work;
  if (!kind || !w) return null;
  const ms = workCpuMs(kind, w);
  return ms > 0 ? ms : null;
}

/** Tier capacity C(v): the chart's "Capacity RPS (assumed)", or a user value for types the chart does not size. */
export function tierCapacity(type: ComponentType, row: PriceRow, cfg: NNode["config"], profile: Profile = "standard"): { C: number | null; source: string } {
  if (profile === "production" && PRODUCTION_TYPES[type.id]?.unlimited) return { C: null, source: "AWS scales it with the traffic: the chart's tier is a billing step, not a limit" };
  let C: number | null = null;
  let source = "";
  const ms = profile === "production" ? workMs(type, cfg) : null, cpus = ms ? vcpusOf(row.size) : null;
  if (ms && cpus) { C = cpuCapacity(cpus, ms); source = `${cpus} vCPU × 1,000 ms ÷ ${Number(ms.toPrecision(4))} ms of CPU for each request`; }
  else if (type.capacity === "chart_tier") { C = row.capacityRps; source = `${row.source}: "Capacity RPS (assumed)" of ${row.id}`; }
  else if (type.capacity === "user" && cfg.capacityRpsPerReplica === undefined && type.documentedCapacity) { C = type.documentedCapacity.value; source = type.documentedCapacity.source; }
  else if (type.capacity === "user") { C = cfg.capacityRpsPerReplica ?? null; source = C === null ? "No capacity set (not in the chart): no limit" : "User-entered capacity per replica"; }
  else if (type.capacity === "consumer") { C = cfg.consumerRatePerReplica ?? null; source = C === null ? "No consumer rate set: no limit" : "User-entered consumer rate per replica"; }
  else source = "Blank capacity cell in the chart: no capacity limit";
  if (C !== null && cfg.capacityScale !== undefined) { C = C * cfg.capacityScale; source += ` × sensitivity scale ${cfg.capacityScale}`; }
  return { C, source };
}

/** F-CAP-01. */
export function caps(type: ComponentType, row: PriceRow, n: number, cfg: NNode["config"], profile: Profile): Caps {
  // production: a measured rate replaces the chart's, and scales the other tiers and the read replicas with it
  const m = profile === "production" && type.capacity === "chart_tier" ? cfg.measured : undefined;
  if (m && cfg.work) cfg = { ...cfg, work: undefined }; // what was measured already includes what a request does
  const cap = tierCapacity(type, row, cfg, profile);
  const scale = m ? m.rps / (getPrice(m.tier)?.capacityRps ?? m.rps) : 1;
  const C = cap.C === null || !m ? cap.C : cap.C * scale;
  const source = m && cap.C !== null ? `Measured: ${m.rps} requests a second on ${m.tier}` : cap.source;
  if (C === null) return { C: null, Cr: 0, capR: Infinity, capW: Infinity, capacity: Infinity, source };
  let Cr = C;
  if (type.replica) {
    const rr = getPrice(type.replica.capacityFrom);
    // what a request does costs a read replica the same CPU as the primary
    if (rr && workMs(type, cfg) && profile === "production") Cr = tierCapacity(type, rr, cfg, profile).C ?? C;
    else { Cr = rr?.capacityRps ?? C; if (cfg.capacityScale !== undefined) Cr = Cr * cfg.capacityScale; }
    if (m) Cr = Cr * scale;
    if (refined(profile)) Cr = Cr * ADVANCED.sqlReplicaScalingEfficiency.value;
  }
  const grown = C + (n - 1) * Cr;
  return { C, Cr, capR: type.replicasAdd.read ? grown : C, capW: type.replicasAdd.write ? grown : C, capacity: grown, source };
}

/** F-CAP-02: fraction of capacity for a read rate R and a write rate W. */
export function util(R: number, W: number, k: Caps): number {
  if (k.C === null) return 0;
  return R / k.capR + W / k.capW;
}

export interface Burst {
  us: number; ub: number; u: number; un: number; served: number;
  headroom: number; excess: number;
  backlog: number;
  /** null = NEVER_DRAINS */
  drain: number | null;
  /** stored percentages */
  usPct: number; uPct: number; servedPct: number;
}

/** F-CAP-04 and F-BURST-01 to F-BURST-05. */
export function burst(l: Loads, k: Caps, w: NWorkload): Burst {
  const us = util(l.rs, l.ws, k);
  const ub = util(l.rb, l.wb, k);
  const u = us + ub;
  const un = u / w.m;
  const headroom = Math.max(0, w.ucap - us);
  const excess = Math.max(0, ub - headroom);
  const served = Math.max(us, Math.min(u, w.ucap));
  const lb = l.rb + l.wb;
  const backlog = excess > 0 ? lb * (excess / ub) * w.T : 0;
  let drain: number | null = 0;
  if (excess > 0) {
    const dh = w.ucap - un;
    drain = dh <= 0 || w.Hn === 0 ? null : (w.T * excess) / dh / 60;
    // what one peak leaves must clear before the next peak starts, or each peak adds to it and it never clears
    if (drain !== null && w.peaksPerMonth > 0 && drain > (w.Hn * 60) / w.peaksPerMonth) drain = null;
  }
  return { us, ub, u, un, served, headroom, excess, backlog, drain, usPct: store(us * 100), uPct: store(u * 100), servedPct: store(served * 100) };
}

/** The node passes F-CHECK-01 and F-CHECK-02 with this option (stored values, as the engine tests them). */
export function passesNode(b: Burst, w: NWorkload, hasBuffered: boolean): boolean {
  if (b.usPct > w.t) return false;
  if (!hasBuffered) return true;
  if (b.drain === null) return false;
  return store(b.drain) <= w.completionWindowMin;
}

/** production: gigabits a second each node of this tier sends or receives at peak, against what it sustains; null when unknown. */
export function networkUse(type: ComponentType, tier: string, n: number, l: Loads, hitPct: number, w: NWorkload, profile: Profile): { gbps: number; limit: number } | null {
  const spec = profile === "production" ? TIER_SPECS[tier] : undefined;
  if (!spec) return null;
  const gbps = (rps: number) => (rps * w.payloadKb * 8) / STANDARD.kbPerGb;
  const reads = l.rs + l.rb, writes = l.ws + l.wb;
  // a cache sends only its hits, and receives each miss once the caller has fetched it
  const hit = type.trait === "read_absorber" ? hitPct / 100 : 1;
  const sent = gbps(reads * hit) / (type.replicasAdd.read ? n : 1);
  const received = gbps(writes + reads * (1 - hit)) / (type.replicasAdd.write ? n : 1);
  return { gbps: Math.max(sent, received), limit: spec.baselineGbps };
}

/** production: connections a tier accepts by default; null when it has no such limit. */
export function maxConnections(type: ComponentType, tier: string, cfg: NNode["config"]): number | null {
  const mem = TIER_SPECS[tier]?.memoryGiB;
  if (!PRODUCTION_TYPES[type.id]?.acceptsConnections || mem === undefined || cfg.pooler) return null;
  return Math.min(AWS_LIMITS.connections.max, Math.floor((mem * 1024 ** 3) / AWS_LIMITS.connections.bytesEach));
}

export function baseLatency(type: ComponentType, row: PriceRow, cfg: NNode["config"], profile: Profile): { B: number; source: string } {
  if (cfg.baseLatencyMs !== undefined) return { B: cfg.baseLatencyMs, source: "User-entered base latency" };
  const real = profile === "production" ? PRODUCTION_TYPES[type.id]?.latency : undefined;
  if (real) return { B: real.value, source: real.source };
  if (row.latencyMs !== null) return { B: row.latencyMs, source: `${row.source}: "Latency ms (assumed)" of ${row.id}` };
  if (type.assumedLatencyMs !== undefined) return { B: type.assumedLatencyMs, source: type.assumedLatencySource ?? "Assumed latency" };
  return { B: 0, source: "No latency given in the chart (0 ms)" };
}

export function erlangC(c: number, rho: number): number {
  if (rho <= 0) return 0;
  if (rho >= 1) return 1;
  const a = c * rho;
  let term = 1;
  let sum = 1;
  for (let k = 1; k < c; k++) { term *= a / k; sum += term; }
  const last = (term * a) / c;
  const tail = last / (1 - rho);
  return tail / (sum + tail);
}

/** The share of the load that only the primary serves: the writes of a part whose replicas take reads alone. */
export const primaryShare = (type: ComponentType, l: Loads): number => {
  const all = loadTotal(l);
  return type.replicasAdd.read && !type.replicasAdd.write && all > 0 ? (l.ws + l.wb) / all : 0;
};

/**
 * F-LAT-01/02. Returns null for SATURATED. Advanced and production profiles: M/M/c with Allen–Cunneen variability
 * (approximate), where the writes of a part with read replicas wait at the primary alone, however many replicas there
 * are. One server follows the chart's M/M/1 unless the design states its own variability (`ownCs2`).
 */
export function latencyOf(type: ComponentType, B: number, b: Burst, k: Caps, n: number, profile: Profile, l: Loads, ownCs2: number | undefined, kneePct?: number): number | null {
  if (k.C === null) return B;
  if (b.servedPct >= 100) return null;
  if (type.latencyLaw === "flat_until_limit") return B;
  if (refined(profile) && (n > 1 || ownCs2 !== undefined)) {
    const wait = (c: number, load: number, cs2: number) => ((erlangC(c, load) * B) / (c * (1 - load))) * ((1 + cs2) / 2);
    const primary = primaryShare(type, l), one = ownCs2 ?? 1, many = n > 1 ? ownCs2 ?? type.cs2 : one;
    const at = (load: number) => B + primary * wait(1, load, one) + (1 - primary) * wait(n, load, many);
    return at(profile === "production" ? kneeLoad(b.served, kneePct, (x) => at(x) >= 2 * B) : b.served);
  }
  return B / (1 - (profile === "production" ? kneeLoad(b.served, kneePct, (x) => x >= 0.5) : b.served));
}

/**
 * The load at which the formula is read, so that its latency doubles where the real part's was measured to. Loads
 * below the knee are stretched up to the formula's own doubling point, and loads above it up to 100%, which stays 100%.
 */
function kneeLoad(served: number, kneePct: number | undefined, doubled: (load: number) => boolean): number {
  if (kneePct === undefined) return served;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (doubled(mid)) hi = mid; else lo = mid; }
  const k = kneePct / 100;
  return served <= k ? (served * hi) / k : hi + ((served - k) * (1 - hi)) / (1 - k);
}

// ---------------- Cost ----------------

export interface CostComponent {
  component: string;
  priceId: string;
  unitPrice: number;
  /** billed quantity under each mode (instance-months, million requests, GB-months …) */
  qtyAlways: number;
  qtyPeak: number;
  unit: string;
  always: number;
  duringPeak: number;
  formula: string;
  inputs: Record<string, number | string>;
}

export interface CostEval {
  components: CostComponent[];
  always: number;
  duringPeak: number;
  normalReplicas: number;
  Hpd: number;
  requestsMonth: number;
  readRequestsMonth: number;
  writeRequestsMonth: number;
  scalesForPeak: boolean;
}

/** F-COST-02: the smallest k from 1 to n whose stored utilisation at the normal rate is at or below t. */
export function normalReplicas(type: ComponentType, row: PriceRow, n: number, l: Loads, cfg: NNode["config"], w: NWorkload, profile: Profile): number {
  const R = (l.rs + l.rb) / w.m, W = (l.ws + l.wb) / w.m;
  for (let k = 1; k <= n; k++) {
    const kk = caps(type, row, k, cfg, profile);
    if (store(util(R, W, kk) * 100) <= w.t) return k;
  }
  return n;
}

export function commitmentFactor(type: ComponentType, commitment: string | undefined, profile: Profile): number {
  if (!refined(profile)) return 1;
  const real = profile === "production" ? PRODUCTION_TYPES[type.id]?.commitment?.[commitment ?? "on_demand"] : undefined;
  if (real) return real.value;
  return ADVANCED.commitment[commitment ?? "on_demand"]?.value ?? 1;
}

/** F-COST-01 to F-COST-08 for one node and one option. Components are rounded to cents. */
/** Billing units of one request: AWS counts a large payload as several requests. */
const chunksOf = (payloadKb: number, billingKb: number | undefined): number => (billingKb ? Math.max(1, ceilSafe(payloadKb / billingKb)) : 1);

export function nodeCost(
  type: ComponentType, row: PriceRow, n: number, l: Loads, b: Burst, cfg: NNode["config"], storageGb: number,
  w: NWorkload, profile: Profile, commitment?: string,
): CostEval {
  const load = loadTotal(l);
  const reads = l.rs + l.rb, writes = l.ws + l.wb;
  const f = 3600 * w.hourFactor;
  const requestsMonth = (load / w.m) * f;
  const readRequestsMonth = (reads / w.m) * f;
  const writeRequestsMonth = (writes / w.m) * f;
  // both totals are always reported, each the cost of this sizing under its own billing mode (spec F-COST-08), so the
  // during-peak hours are worked out whichever mode the workload selects
  const scalesForPeak = w.m > 1 && type.scalesOnDemand;
  const nr = scalesForPeak ? normalReplicas(type, row, n, l, cfg, w, profile) : n;
  const Hpd = b.drain === null ? 730 : Math.min(730, w.Hp + (w.peaksPerMonth * b.drain) / 60);
  const replicaHoursPeak = scalesForPeak ? nr * (730 - Hpd) + n * Hpd : n * 730;
  const cf = commitmentFactor(type, commitment, profile);
  const multiAZ = profile === "advanced" && hasStandby(type, cfg, profile) ? 2 : 1;
  const prod = profile === "production" ? PRODUCTION_TYPES[type.id] ?? {} : null;
  const comps: CostComponent[] = [];
  const money = (x: Decimal.Value) => cents(x);
  /** production profile: the charges of a real bill that the chart leaves out */
  const productionComponents = (): CostComponent[] => {
    const out: CostComponent[] = [];
    const add = (component: string, key: string, qty: number, unit: string, formula: string, inputs: Record<string, number | string>) => out.push(flat(component, key, qty, unit, formula, inputs, profile));
    if (prod!.metered === "lcu") {
      const normal = lcusAt(load / w.m, w.payloadKb), peak = lcusAt(load, w.payloadKb);
      add("hours", "alb.hour", n * 730, "hours", "load balancers × 730 × price per hour", { n });
      add("capacity_units", "alb.lcu", normal * w.Hn + peak * w.Hp, "LCU-hours", "(LCU at the normal rate × Hn + LCU at peak × Hp) × price per LCU-hour", { normal: store(normal, 6), peak: store(peak, 6), Hn: store(w.Hn, 6), Hp: store(w.Hp, 6) });
    }
    for (const r of prod!.requests ?? []) {
      const reqs = r.of === "read" ? readRequestsMonth : r.of === "write" ? writeRequestsMonth : requestsMonth;
      const chunks = chunksOf(w.payloadKb, prod!.billingKb);
      add(`${r.component}`, r.priceKey, (reqs * chunks) / 1_000_000, "million requests", chunks > 1 ? "requests × billing units per request ÷ 1,000,000 × price per million" : "requests ÷ 1,000,000 × price per million", { requests: store(reqs, 0), ...(chunks > 1 ? { unitsPerRequest: chunks } : {}) });
    }
    if (prod!.logs) add("logs", "logs.ingest", (requestsMonth * w.logKb!) / STANDARD.kbPerGb, "GB", "requests × KB logged per request ÷ 1,000,000 × price per GB", { requests: store(requestsMonth, 0), logKb: w.logKb! });
    if (hasStandby(type, cfg, profile) && (prod!.standby === "primary" || n === 1)) {
      const price = new Decimal(row.price).mul(cf).toNumber();
      const c = money(price);
      out.push({ component: "standby", priceId: row.id, unitPrice: price, unit: "instance-months", qtyAlways: 1, qtyPeak: 1, always: c, duringPeak: c, formula: "one more replica in another zone × price", inputs: { quantity: 1, price } });
      const disk = type.pricing.find((r) => r.driver === "gb_stored" && !r.shared);
      if (disk?.driver === "gb_stored") add("standby_storage", disk.priceKey, storageGb, "GB-months", "storageGb × price per GB-month, for the standby replica", { storageGb });
    }
    const vcpu = TIER_SPECS[row.id]?.vcpu;
    if (cfg.pooler && prod!.acceptsConnections && vcpu) add("pooler", "pooler", vcpu * 730, "vCPU-hours", "vCPUs of the database × 730 × price per vCPU-hour", { vcpu });
    // burstable CPU: use above the baseline, on every replica of this tier (a primary's read replicas are another tier)
    const burstable = BURSTABLE[row.id];
    if (burstable) {
      const copies = type.replica ? 1 : n;
      const over = (u: number) => Math.max(0, Math.min(1, u) - burstable.baseline) * burstable.vcpu;
      const atNormal = (k: number) => util(reads / w.m, writes / w.m, caps(type, row, k, cfg, profile));
      const qtyAlways = copies * (over(b.un) * w.Hn + over(b.u) * w.Hp);
      const qtyPeak = scalesForPeak ? nr * over(atNormal(nr)) * (730 - Hpd) + copies * over(b.u) * Hpd : qtyAlways;
      if (qtyAlways > 0 || qtyPeak > 0) {
        const a = flat("cpu_credits", burstable.priceKey, qtyAlways, "vCPU-hours", "vCPUs × (utilisation − baseline) × hours × price, utilisation taken as CPU use", { vcpu: burstable.vcpu, baseline: burstable.baseline, normal: store(b.un, 6), peak: store(b.u, 6) }, profile);
        const d = flat("cpu_credits", burstable.priceKey, qtyPeak, "vCPU-hours", "", {}, profile);
        const used = w.prov === "always" ? a : d;
        out.push({ ...a, qtyPeak: d.qtyPeak, duringPeak: d.duringPeak, inputs: { ...a.inputs, quantity: used.inputs.quantity! } });
      }
    }
    return out;
  };
  for (const rule of pricingRules(type, profile, w.priceDate)) {
    if (rule.driver === "replica_months" && prod?.metered) continue; // billed by use below
    if (rule.driver === "replica_months" || rule.driver === "primary_months") {
      const price = new Decimal(row.price).mul(cf).mul(multiAZ);
      const instances = rule.driver === "primary_months" ? 1 : n;
      const hoursAlways = instances * 730;
      const hoursPeak = rule.driver === "primary_months" ? 730 : replicaHoursPeak;
      comps.push({
        component: rule.component, priceId: row.id, unitPrice: price.toNumber(), unit: "instance-months",
        qtyAlways: instances, qtyPeak: hoursPeak / 730,
        always: money(price.mul(hoursAlways).div(730)), duringPeak: money(price.mul(hoursPeak).div(730)),
        formula: w.prov === "during_peak" && scalesForPeak && rule.driver === "replica_months"
          ? "price × (normalReplicas × (730 − Hpd) + n × Hpd) ÷ 730"
          : "price × instances",
        inputs: { price: price.toNumber(), n: instances, ...(w.prov === "during_peak" && scalesForPeak && rule.driver === "replica_months" ? { normalReplicas: nr, Hpd: store(Hpd, 6) } : {}) },
      });
    } else if (rule.driver === "read_replica_months") {
      const rr = priceFor(rule.priceKey, profile)!;
      const price = new Decimal(rr.price).mul(cf).mul(multiAZ);
      const k = n - 1;
      if (k <= 0) continue;
      const c = money(price.mul(k));
      comps.push({ component: rule.component, priceId: rr.id, unitPrice: price.toNumber(), unit: "instance-months", qtyAlways: k, qtyPeak: k, always: c, duringPeak: c, formula: "(n − 1) × replica price", inputs: { n, price: price.toNumber() } });
    } else if (rule.driver === "gb_stored") {
      const rr = priceFor(rule.priceKey, profile)!;
      const qty = (rule.shared ? storageGb : storageGb * n) * multiAZ; // a standby copy keeps the data as well
      const c = money(new Decimal(rr.price).mul(qty));
      comps.push({ component: rule.component, priceId: rr.id, unitPrice: Number(rr.price), unit: "GB-months", qtyAlways: qty, qtyPeak: qty, always: c, duringPeak: c, formula: `storageGb${rule.shared ? "" : " × n"}${multiAZ > 1 ? " × 2 (the standby replica)" : ""} × price per GB-month`, inputs: { storageGb, ...(rule.shared ? {} : { n }), price: Number(rr.price) } });
    } else if (rule.driver === "gb_out") {
      const rr = priceFor(rule.priceKey, profile)!;
      const gb = gbOut(l, w);
      if (prod?.egressBands) { comps.push(...bandComponents(rule.component, gb, prod.egressBands, profile)); continue; }
      const c = money(new Decimal(rr.price).mul(gb));
      comps.push({ component: rule.component, priceId: rr.id, unitPrice: Number(rr.price), unit: "GB", qtyAlways: gb, qtyPeak: gb, always: c, duringPeak: c, formula: "read requests a month × payload KB ÷ 1,000,000 × price per GB", inputs: { reads: store(readRequestsMonth, 0), payloadKb: w.payloadKb } });
    } else if (rule.driver === "monthly_units") {
      const units = cfg.units?.[rule.setting.key] ?? rule.setting.default;
      if (units > 0) comps.push(flat(rule.component, rule.priceKey, units, rule.unit, "quantity a month × price", {}, profile));
    } else if (rule.driver === "units_per_request") {
      const each = cfg.units?.[rule.setting.key] ?? rule.setting.default;
      if (each > 0) comps.push(flat(rule.component, rule.priceKey ?? `${row.id}${rule.tierSuffix ?? ""}`, (requestsMonth * each) / rule.per, rule.unit, "requests a month × quantity per request ÷ billing unit × price", { requests: store(requestsMonth, 0), perRequest: each, billingUnit: rule.per }, profile));
    } else if (rule.driver === "gb_moved") {
      const reqs = rule.of === "read" ? readRequestsMonth : rule.of === "write" ? writeRequestsMonth : requestsMonth;
      if (reqs > 0) comps.push(flat(rule.component, rule.priceKey, (reqs * w.payloadKb) / STANDARD.kbPerGb, "GB", "requests a month × payload KB ÷ 1,000,000 × price per GB", { requests: store(reqs, 0), payloadKb: w.payloadKb }, profile));
    } else {
      // per-request rules (F-COST-03, F-COST-06)
      const rr = priceFor(rule.priceKey, profile)!;
      let reqs = rule.driver === "read_requests" ? readRequestsMonth : rule.driver === "write_requests" ? writeRequestsMonth : requestsMonth;
      let mult = 1;
      if (refined(profile)) {
        // billing units per request come from the pricing rule (registry data), not from the type's name
        if (rule.advancedUnits === "sqs_chunks") mult = 3 * Math.max(1, ceilSafe(w.payloadKb / ADVANCED.sqsChunkKB.value));
        if (rule.advancedUnits === "read_units") mult = Math.max(1, ceilSafe(w.payloadKb / ADVANCED.rruKB.value));
        if (!rule.advancedUnits) mult = chunksOf(w.payloadKb, prod?.billingKb);
        if (rule.advancedUnits === "write_units") mult = Math.max(1, ceilSafe(w.payloadKb / ADVANCED.wruKB.value));
      }
      // drop binary noise (244,049,999.99999997 → 244,050,000) before money is rounded half-up: a tie would go down
      reqs = Number((reqs * mult).toPrecision(14));
      const millions = reqs / 1_000_000;
      const units = mult !== 1 ? ` × ${mult} billing units per request (advanced)` : "";
      // a banded price is billed as one line per band, so every line is price × quantity (the chart's rule). The first
      // band is a whole number of millions at a two-decimal price, so it is whole cents and splitting never moves a total.
      const band = rule.bandKey && rule.bandFromMillions !== undefined && millions > rule.bandFromMillions ? { row: priceFor(rule.bandKey, profile)!, from: rule.bandFromMillions } : null;
      const first = band ? band.from : millions;
      const c1 = money(new Decimal(rr.price).mul(first));
      comps.push({
        component: rule.component, priceId: rr.id, unitPrice: Number(rr.price), unit: "million requests", qtyAlways: first, qtyPeak: first, always: c1, duringPeak: c1,
        formula: band ? `first ${band.from} million requests × price per million${units}` : `requests ÷ 1,000,000 × price per million${units}`,
        inputs: { requests: store(band ? band.from * 1_000_000 : reqs, 0), price: Number(rr.price), ...(mult !== 1 ? { unitsPerRequest: mult } : {}) },
      });
      if (band) {
        const rest = new Decimal(millions).minus(band.from).toNumber();
        const c2 = money(new Decimal(band.row.price).mul(rest));
        comps.push({
          component: `${rule.component}.band2`, priceId: band.row.id, unitPrice: Number(band.row.price), unit: "million requests", qtyAlways: rest, qtyPeak: rest, always: c2, duringPeak: c2,
          formula: `requests over ${band.from} million ÷ 1,000,000 × band price per million${units}`,
          inputs: { requests: store(rest * 1_000_000, 0), price: Number(band.row.price), ...(mult !== 1 ? { unitsPerRequest: mult } : {}) },
        });
      }
    }
  }
  if (prod) comps.push(...productionComponents());
  const always = money(comps.reduce((s, c) => s.plus(c.always), new Decimal(0)));
  const duringPeak = money(comps.reduce((s, c) => s.plus(c.duringPeak), new Decimal(0)));
  return { components: comps, always, duringPeak, normalReplicas: nr, Hpd, requestsMonth, readRequestsMonth, writeRequestsMonth, scalesForPeak };
}

/** One line per volume band, so every line stays price × quantity. */
function bandComponents(component: string, gb: number, bands: Band[], profile: Profile): CostComponent[] {
  const out: CostComponent[] = [];
  bands.forEach((band, i) => {
    const qty = Math.min(gb, bands[i + 1]?.fromGb ?? Infinity) - band.fromGb;
    if (qty <= 0 && i > 0) return;
    out.push(flat(i === 0 ? component : `${component}.band${i + 1}`, band.priceKey, Math.max(0, qty), "GB", "GB in this volume band × price per GB", {}, profile));
  });
  return out;
}

/** A charge that is the same under both billing modes: quantity × price, rounded to cents. */
function flat(component: string, priceKey: string, qty: number, unit: string, formula: string, inputs: Record<string, number | string>, profile: Profile): CostComponent {
  const r = priceFor(priceKey, profile)!;
  const q = Number(qty.toPrecision(14)); // drop binary noise before rounding half-up
  const c = cents(new Decimal(r.price).mul(q));
  return { component, priceId: r.id, unitPrice: Number(r.price), unit, qtyAlways: q, qtyPeak: q, always: c, duringPeak: c, formula, inputs: { ...inputs, quantity: store(q, 6), price: Number(r.price) } };
}

/** Load-balancer capacity units in use at a request rate: the larger of data processed and new connections. */
/**
 * A percentile of the time along a path, from the mean time of each part: the sum, plus the root of the summed squares of
 * how far each part's percentile lies above its mean. An exponential part's lies ln(1 ÷ (1 − q)) × mean; a measured part
 * gives its own multiple. Every part adds, so a slower part never gives a lower percentile.
 */
export function pathPercentile(worst: number, ms: number[], usual: number, measured: (number | undefined)[]): number {
  if (measured.some((x) => x !== undefined)) return worst + Math.sqrt(ms.reduce((s, x, i) => s + (((measured[i] ?? usual) - 1) * x) ** 2, 0));
  return worst + (usual - 1) * Math.sqrt(ms.reduce((s, x) => s + x * x, 0));
}
export const EXPONENTIAL = { p95: Math.log(1 / (1 - 0.95)), p99: Math.log(1 / (1 - 0.99)) };

/** Production: the time a function runs beyond what its price per million holds. It waits for every part it calls, so the
 *  engine adds this once the latencies are known; the Sizer leaves it out and claims no proven minimum when it applies. */
export function withDuration(c: CostEval, type: ComponentType, w: NWorkload, durationMs: number | null, profile: Profile): CostEval {
  const billed = profile === "production" ? PRODUCTION_TYPES[type.id]?.billedDuration : undefined;
  if (!billed || durationMs === null || durationMs <= billed.includedMs || c.requestsMonth <= 0) return c;
  const line = flat("duration", billed.priceKey, (c.requestsMonth * (durationMs - billed.includedMs) * billed.memoryGb) / 1000, "GB-seconds",
    `requests a month × (run time at peak − ${billed.includedMs} ms already in the price per million) × GB of memory × price per GB-second`,
    { requests: store(c.requestsMonth, 0), runTimeMs: store(durationMs), memoryGb: billed.memoryGb }, profile);
  return { ...c, components: [...c.components, line], always: cents(new Decimal(c.always).plus(line.always)), duringPeak: cents(new Decimal(c.duringPeak).plus(line.duringPeak)) };
}

export function lcusAt(rps: number, payloadKb: number): number {
  const gbPerHour = (rps * 3600 * payloadKb) / STANDARD.kbPerGb;
  return Math.max(gbPerHour / PRODUCTION.lcu.gbPerHour.value, rps / PRODUCTION.requestsPerConnection.value / PRODUCTION.lcu.newConnectionsPerSecond.value);
}

/** The cost the workload's billing mode selects. */
export function modeCost(c: CostEval, w: NWorkload): number {
  return w.prov === "always" ? c.always : c.duringPeak;
}

/** F-COST-07: data sent out, reads only. */
export function transferGb(w: NWorkload): number {
  return (((w.rps * w.r) / 100) * 3600 * w.hourFactor * w.payloadKb) / STANDARD.kbPerGb;
}

/** GB a node with a gb_out pricing rule (the CDN) sends out a month: its read requests × payload. */
export function gbOut(l: Loads, w: NWorkload): number {
  return (((l.rs + l.rb) / w.m) * (3600 * w.hourFactor) * w.payloadKb) / STANDARD.kbPerGb;
}

/** GB already billed as egress by gb_out nodes (CDN), which F-COST-07 must not bill again. */
export function cdnEgressGb(nodes: { type: ComponentType; loads: Loads }[], w: NWorkload): number {
  let gb = 0;
  for (const n of nodes) if (n.type.pricing.some((r) => r.driver === "gb_out")) gb += gbOut(n.loads, w);
  return gb;
}

/** F-COST-07 cost, less `lessGb` already billed elsewhere (CDN egress). */
export function transferCost(w: NWorkload, lessGb = 0): number {
  const row = getPrice(STANDARD.transferPriceKey)!;
  return cents(new Decimal(row.price).mul(Math.max(0, transferGb(w) - lessGb)));
}

// ---------------- Costs of the whole design, not of one part ----------------

export interface SystemCosts {
  /** GB sent out that the design pays for as data transfer (CDN egress is billed on the CDN) */
  outGb: number;
  cdnGb: number;
  /** one line outside production; one per volume band in it */
  out: CostComponent[];
  /** production only: GB × billed sides, and its line */
  zoneGb: number;
  zone: CostComponent | null;
  outCost: number;
  zoneCost: number;
}

/** Data sent out (F-COST-07) and traffic between zones. No size changes them, so the Sizer adds them as a constant. */
export function systemCosts(nodes: { type: ComponentType; loads: Loads }[], edges: NEdge[], edgeShares: Map<string, Loads>, typeOf: (id: string) => ComponentType, w: NWorkload, profile: Profile): SystemCosts {
  const production = profile === "production";
  // bytes a CDN node already bills as its egress are not billed a second time as data sent out
  const cdnGb = w.transfer ? cdnEgressGb(nodes, w) : 0;
  const outGb = w.transfer ? Math.max(0, transferGb(w) - cdnGb) : 0;
  const out = !w.transfer ? [] : production ? bandComponents("data_out", outGb, EGRESS_BANDS, profile) : [];
  const outCost = !w.transfer ? 0 : production ? cents(out.reduce((s, c) => s.plus(c.always), new Decimal(0))) : transferCost(w, cdnGb);
  let zoneGb = 0;
  if (production) for (const e of edges) {
    const a = PRODUCTION_TYPES[typeOf(e.from).id]?.zonal, b = PRODUCTION_TYPES[typeOf(e.to).id]?.zonal;
    if (!a || !b) continue; // one end is a regional service, or an Application Load Balancer, whose zone crossing is free
    // what a cache misses is fetched by the service that called the cache, so its side of the transfer is billed
    const caller = a === "instance" || (typeOf(e.from).trait === "read_absorber" && edges.some((x) => x.to === e.from && !x.back && PRODUCTION_TYPES[typeOf(x.from).id]?.zonal === "instance"));
    const sides = (caller ? 1 : 0) + (b === "instance" ? 1 : 0);
    const share = e.locality === "spread" ? PRODUCTION.crossZoneShare.value : e.locality === "cross_az" ? 1 : 0;
    const s = edgeShares.get(e.id)!;
    zoneGb += (((w.rps * loadTotal(s)) / 100) * 3600 * w.hourFactor * w.payloadKb) / STANDARD.kbPerGb * share * sides;
  }
  const zone = zoneGb > 0 ? flat("cross_zone", "zone.transfer", zoneGb, "GB", "Σ over connections of GB carried × share crossing zones × billed sides × price per GB", { share: PRODUCTION.crossZoneShare.value }, profile) : null;
  return { outGb, cdnGb, out, zoneGb, zone, outCost, zoneCost: zone?.always ?? 0 };
}
