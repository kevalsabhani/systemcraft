// Calibration: what a running system's own metrics say each part can take, and how far the engine's predictions are
// from what was measured. A part whose data cannot support a figure keeps the price chart's, and the reason is given.
import type { Architecture } from "@systemcraft/shared";
import { getType } from "@systemcraft/knowledge";
import { clone, runEngine, statOf, type Observed } from "@systemcraft/engine";
import { ImportError } from "./draft";

export type MetricName = "rps" | "cpu" | "latency" | "memory" | "hit_rate" | "errors" | "p95" | "p99";
/** node → metric → time (ms) → value. rps: requests a second to all copies together. cpu, memory, hit_rate, errors: percent. latency, p95, p99: ms. */
export type Metrics = Map<string, Map<MetricName, Map<number, number>>>;

/** Other units people have, turned into ours. */
const UNITS: Record<string, [MetricName, number]> = { rps: ["rps", 1], rpm: ["rps", 1 / 60], cpu: ["cpu", 1], cpu_ratio: ["cpu", 100], latency: ["latency", 1], latency_ms: ["latency", 1], latency_s: ["latency", 1000], p95: ["p95", 1], p95_ms: ["p95", 1], p95_s: ["p95", 1000], p99: ["p99", 1], p99_ms: ["p99", 1], p99_s: ["p99", 1000], memory: ["memory", 1], hit_rate: ["hit_rate", 1], errors: ["errors", 1] };
const MAX_POINTS = 500_000;

/**
 * Reads three formats, told apart by their content:
 *  - CSV with the columns time,node,metric,value
 *  - `aws cloudwatch get-metric-data` output whose Labels are "<node>.<metric>"
 *  - a Prometheus range query whose series have the labels `node` and `metric`
 */
export function parseMetrics(input: string): Metrics {
  const out: Metrics = new Map();
  let points = 0;
  const add = (node: string, metric: string, t: number, v: number) => {
    const u = UNITS[metric.trim().toLowerCase()];
    if (!u) throw new ImportError(`Unknown metric "${metric}". Use one of: ${Object.keys(UNITS).join(", ")}.`);
    if (!Number.isFinite(t) || !Number.isFinite(v)) return; // gaps are NaN in Prometheus
    if (++points > MAX_POINTS) throw new ImportError(`More than ${MAX_POINTS.toLocaleString("en-US")} points: use a longer step.`);
    const m = out.get(node) ?? new Map(); out.set(node, m);
    const s = m.get(u[0]) ?? new Map(); m.set(u[0], s);
    s.set(Math.round(t / 60_000) * 60_000, v * u[1]);
  };
  const s = input.trim();
  if (s.startsWith("{")) {
    let j: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    try { j = JSON.parse(s); } catch { throw new ImportError("This is not valid JSON."); }
    if (Array.isArray(j.MetricDataResults)) {
      for (const r of j.MetricDataResults) {
        const at = String(r.Label ?? "").lastIndexOf(".");
        if (at < 1) throw new ImportError(`Label each query "<node>.<metric>", for example api1.rps. Found "${r.Label}".`);
        (r.Timestamps ?? []).forEach((t: string, i: number) => add(r.Label.slice(0, at), r.Label.slice(at + 1), Date.parse(t), Number(r.Values[i])));
      }
    } else if (j.data?.resultType === "matrix") {
      for (const r of j.data.result) {
        if (!r.metric?.node || !r.metric?.metric) throw new ImportError("Give every series the labels node and metric, for example with label_replace.");
        for (const [t, v] of r.values) add(r.metric.node, r.metric.metric, t * 1000, Number(v));
      }
    } else throw new ImportError("This JSON is neither CloudWatch get-metric-data output nor a Prometheus range query.");
  } else {
    const [head, ...rows] = s.split(/\r?\n/);
    const cols = (head ?? "").split(",").map((c) => c.trim().toLowerCase());
    const [t, n, m, v] = ["time", "node", "metric", "value"].map((c) => cols.indexOf(c));
    if (Math.min(t, n, m, v) < 0) throw new ImportError("The first line must name the columns time,node,metric,value.");
    for (const row of rows) { const c = row.split(",").map((x) => x.trim()); if (c.length >= 4) add(c[n], c[m], /^\d+(\.\d+)?$/.test(c[t]) ? Number(c[t]) * 1000 : Date.parse(c[t]), c[v] === "" ? NaN : Number(c[v])); }
  }
  if (!points) throw new ImportError("There are no data points in this file.");
  return out;
}

/** What a review needs of each part's measurements. */
export function observedFrom(a: Architecture, data: Metrics): Observed {
  const unknown = [...data.keys()].filter((k) => !a.nodes.some((n) => n.id === k));
  if (unknown.length) throw new ImportError(`Not in the design: ${unknown.join(", ")}. Its components are ${a.nodes.map((n) => n.id).join(", ")}.`);
  return Object.fromEntries([...data].map(([id, m]) => {
    const stat = (k: MetricName) => statOf([...(m.get(k)?.values() ?? [])]);
    return [id, { rps: stat("rps"), cpu: stat("cpu"), memory: stat("memory"), latency: stat("latency"), hitRatePct: stat("hit_rate")?.avg, errorsPct: stat("errors")?.avg }];
  }));
}

const quantile = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

export interface PartFit {
  node: string;
  /** requests a second one copy serves at 100% CPU; null when the data cannot say */
  capacityRps: number | null;
  /** how well a straight line fits, 0 to 1 */
  r2: number | null;
  points: number;
  /** the CPU (%) above which the median latency was at least twice its value at low load; null when it never was */
  kneePct: number | null;
  /** the 95th and 99th percentile of latency as multiples of its mean, in the busier half of the period */
  p95: number | null; p99: number | null;
  note: string;
}
const MIN_POINTS = 30, MIN_PEAK_CPU = 30, MIN_R2 = 0.7;

function fit(node: string, m: Map<MetricName, Map<number, number>>, copies: number, until: number): PartFit {
  const cpu = m.get("cpu"), rps = m.get("rps"), lat = m.get("latency");
  // how far the slowest requests are from the mean, when the part is busy
  const busy = lat ? [...lat].filter(([t, v]) => t <= until && v > 0) : [], order = rps ? quantile(busy.map(([t]) => rps.get(t) ?? 0).concat(0), 0.5) : 0;
  const tail = (k: "p95" | "p99") => {
    const xs = busy.filter(([t]) => (rps?.get(t) ?? 0) >= order && m.get(k)?.has(t)).map(([t, v]) => m.get(k)!.get(t)! / v);
    return xs.length >= MIN_POINTS ? Number(Math.min(1000, Math.max(1, quantile(xs, 0.5))).toPrecision(3)) : null;
  };
  const tails = { p95: tail("p95"), p99: tail("p99") };
  const none = (note: string, points = 0, r2: number | null = null): PartFit => ({ node, capacityRps: null, r2, points, kneePct: null, ...tails, note });
  if (!cpu || !rps) return none("needs both rps and cpu");
  const xy = [...rps].filter(([t]) => t <= until && cpu.has(t)).map(([t, x]) => [x, cpu.get(t)!, lat?.get(t)] as const);
  if (xy.length < MIN_POINTS) return none(`${xy.length} minutes with both rps and cpu; ${MIN_POINTS} are needed`, xy.length);
  const n = xy.length, mx = xy.reduce((s, p) => s + p[0], 0) / n, my = xy.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const [x, y] of xy) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
  const slope = sxy / sxx, r2 = sxx && syy ? sxy ** 2 / (sxx * syy) : 0, peak = quantile(xy.map((p) => p[1]), 0.99);
  if (peak < MIN_PEAK_CPU) return none(`the CPU stayed under ${MIN_PEAK_CPU}%, too little load to tell its limit from`, n, r2);
  if (!(slope > 0) || r2 < MIN_R2) return none("the CPU does not follow the request rate, so something else is using it", n, r2);
  let kneePct: number | null = null;
  const withLat = xy.filter((p) => p[2] !== undefined);
  if (withLat.length >= MIN_POINTS) {
    const low = quantile(withLat.map((p) => p[1]), 0.25), base = quantile(withLat.filter((p) => p[1] <= low).map((p) => p[2]!), 0.5);
    for (let c = Math.ceil(low / 5) * 5; c < 100 && kneePct === null; c += 5) {
      const bin = withLat.filter((p) => p[1] >= c && p[1] < c + 5).map((p) => p[2]!);
      if (bin.length >= 5 && quantile(bin, 0.5) >= 2 * base) kneePct = c;
    }
  }
  const idle = my - slope * mx; // CPU used with no requests is not available to them
  return { node, capacityRps: (100 - idle) / slope / copies, r2, points: n, kneePct, ...tails, note: peak < 60 ? `the CPU only reached ${peak.toFixed(0)}%, so the limit is an extrapolation` : "" };
}

export interface Comparison { node: string; metric: "rps" | "cpu" | "latency"; predicted: number; observed: number; errorPct: number }
export interface Calibration {
  architecture: Architecture;
  parts: PartFit[];
  /** predictions against later measurements that the fit did not see, before and after calibrating */
  before: Comparison[]; after: Comparison[];
}

/** The engine at the busiest observed load of a period, beside what was measured then. */
export function compareWithMetrics(a: Architecture, data: Metrics, from = -Infinity): Comparison[] {
  const incoming = new Set(a.edges.map((e) => e.to));
  const entries = a.nodes.filter((n) => !incoming.has(n.id) && data.get(n.id)?.has("rps"));
  if (!entries.length) return [];
  const total = new Map<number, number>();
  for (const n of entries) for (const [t, v] of data.get(n.id)!.get("rps")!) if (t >= from) total.set(t, (total.get(t) ?? 0) + v);
  if (!total.size) return [];
  const target = quantile([...total.values()], 0.95);
  // the minutes within 5% of that load, so that one odd minute does not decide the result
  const near = [...total].filter(([, v]) => Math.abs(v - target) <= 0.05 * target).map(([t]) => t);
  const r = runEngine({ ...clone(a), workload: { ...a.workload, rps: target, peakMultiplier: 1 } }, { skipReliability: true });
  const out: Comparison[] = [];
  for (const n of r.nodes) for (const [metric, pv] of [["rps", n.totalRps], ["cpu", n.utilisation], ["latency", n.latency]] as const) {
    const seen = near.map((t) => data.get(n.nodeId)?.get(metric)?.get(t)).filter((v): v is number => v !== undefined);
    if (!seen.length || pv?.value == null) continue;
    const observed = quantile(seen, 0.5);
    // the rate where requests enter is what the engine was given, so its match proves nothing
    if (metric === "rps" && entries.some((e) => e.id === n.nodeId)) continue;
    if (observed > 0) out.push({ node: n.nodeId, metric, predicted: pv.value, observed, errorPct: ((pv.value - observed) / observed) * 100 });
  }
  return out;
}

/** Fit each part on the first 70% of the period, and judge the result on the rest. */
export function calibrate(a: Architecture, data: Metrics): Calibration {
  const times = [...data.values()].flatMap((m) => [...m.values()].flatMap((s) => [...s.keys()]));
  const start = times.reduce((x, y) => Math.min(x, y), Infinity), end = times.reduce((x, y) => Math.max(x, y), -Infinity), split = start + 0.7 * (end - start);
  const unknown = [...data.keys()].filter((k) => !a.nodes.some((n) => n.id === k));
  if (unknown.length) throw new ImportError(`Not in the design: ${unknown.join(", ")}. Its components are ${a.nodes.map((n) => n.id).join(", ")}.`);
  const out: Architecture = { ...clone(a), profile: "production" };
  const parts = [...data].map(([id, m]) => {
    const n = out.nodes.find((x) => x.id === id)!, type = getType(n.type);
    const f = fit(id, m, n.tier.replicas, split);
    const seen = { ...(f.kneePct !== null && f.kneePct >= 5 ? { kneePct: f.kneePct } : {}), ...(f.p95 !== null ? { p95: f.p95 } : {}), ...(f.p99 !== null ? { p99: f.p99 } : {}) };
    if (Object.keys(seen).length) n.config.observedLatency = seen;
    if (f.capacityRps === null) return f;
    const rps = Number(f.capacityRps.toPrecision(3));
    if (type?.capacity === "chart_tier") n.config.measured = { rps, tier: n.tier.instanceSize };
    else if (type?.capacity === "user") n.config.capacityRpsPerReplica = rps;
    else return { ...f, note: "this component has no fixed capacity, so there is nothing to set" };
    return { ...f, capacityRps: rps };
  });
  return { architecture: out, parts, before: compareWithMetrics({ ...clone(a), profile: "production" }, data, split), after: compareWithMetrics(out, data, split) };
}

/** The median size of the errors, in percent. */
export const typicalError = (c: Comparison[]): number | null => (c.length ? quantile(c.map((x) => Math.abs(x.errorPct)), 0.5) : null);
