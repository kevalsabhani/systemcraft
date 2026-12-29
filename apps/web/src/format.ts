import type { EngineResult, Health, PValue, Verdict } from "@systemcraft/shared";
import { getPrice, getType, PRODUCTION } from "@systemcraft/knowledge";
import { compare, describeMutation, resolveTier, tierName } from "@systemcraft/engine";
import type { Architecture, Mutation } from "@systemcraft/shared";

/** "short" is for reading at a glance (canvas cards and lines): whole units, no decimals above 10. */
export type NumFormat = "auto" | "avail" | "plain" | "short";

/** Number formatters, one per option set. Creating an Intl.NumberFormat is slow (toLocaleString with options builds
 *  one on every call), and a re-render formats hundreds of numbers: this cache took 25 ms off each edit. */
const NUMBER_FORMATS = new Map<string, Intl.NumberFormat>();
export function numberFormat(maxDp: number, minDp = 0): Intl.NumberFormat {
  const key = `${maxDp}:${minDp}`;
  let f = NUMBER_FORMATS.get(key);
  if (!f) { f = new Intl.NumberFormat("en-US", { maximumFractionDigits: maxDp, minimumFractionDigits: minDp }); NUMBER_FORMATS.set(key, f); }
  return f;
}

function loc(v: number, maxDp: number, minDp = 0): string {
  return numberFormat(maxDp, minDp).format(v);
}

const MONEY_UNITS = new Set(["usd_per_month", "usd", "USD", "USD/month"]);

/** Money with $, thousands separators and 2 decimals. */
export function money(v: number | null | undefined, perMonth = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v < 0 ? "−" : ""}$${loc(Math.abs(v), 2, 2)}${perMonth ? "/mo" : ""}`;
}

/** Text for a figure in a state other than OK. */
export function stateText(state: string | undefined, unit: string): string | null {
  switch (state) {
    case "SATURATED": return "Overloaded";
    case "NEVER_DRAINS": return "Never drains";
    case "NOT_APPLICABLE": return unit === "percent" || unit === "rps" ? "no limit" : "n/a";
    default: return null;
  }
}

/** The path the canvas marks: the slowest one, or, when a part on it is overloaded and no time exists, the path from an
 *  entry that crosses the most overloaded parts. Draws engine results; computes no figure. */
export function markedPath(r: EngineResult): { ids: string[]; overloaded: boolean } {
  if (r.latency.criticalPath.length) return { ids: r.latency.criticalPath, overloaded: false };
  const full = new Set(r.nodes.filter((n) => n.onRequestPath && n.latency.state === "SATURATED").map((n) => n.nodeId));
  if (!full.size) return { ids: [], overloaded: false };
  const on = new Map(r.nodes.map((n) => [n.nodeId, n.onRequestPath]));
  const next = new Map<string, string[]>(), entered = new Set<string>();
  for (const e of r.edges) if (e.live && !e.backEdge && on.get(e.from) && on.get(e.to)) { next.set(e.from, [...(next.get(e.from) ?? []), e.to]); entered.add(e.to); }
  // most overloaded parts first; between equals the longer route, so that it runs on to the last part a request visits
  const longer = (x: { n: number; ids: string[] }, y: { n: number; ids: string[] }) => x.n > y.n || (x.n === y.n && x.ids.length > y.ids.length);
  const memo = new Map<string, { n: number; ids: string[] }>();
  const from = (id: string, seen: Set<string>): { n: number; ids: string[] } => {
    const known = memo.get(id);
    if (known) return known;
    let best = { n: 0, ids: [] as string[] };
    for (const to of next.get(id) ?? []) if (!seen.has(to)) { const x = from(to, new Set([...seen, to])); if (longer(x, best)) best = x; }
    const out = { n: best.n + (full.has(id) ? 1 : 0), ids: [id, ...best.ids] };
    memo.set(id, out);
    return out;
  };
  let best = { n: 0, ids: [] as string[] };
  for (const n of r.nodes) if (n.onRequestPath && !entered.has(n.nodeId)) { const x = from(n.nodeId, new Set([n.nodeId])); if (longer(x, best)) best = x; }
  return { ids: best.ids, overloaded: true };
}

/** A figure rounded for a glance. A share never rounds onto 100%: 99.6% reads 99%, and 100.2% reads 101%. */
function shortFmt(v: number, unit: string): string {
  const whole = (x: number) => loc(x, Math.abs(x) >= 10 || Number.isInteger(x) ? 0 : 1);
  if (MONEY_UNITS.has(unit)) return `${v < 0 ? "−" : ""}$${Math.abs(v) >= 10 || v === 0 ? loc(Math.abs(v), 0) : loc(Math.abs(v), 2, 2)}/mo`;
  if (unit === "percent" || unit === "%") return `${v < 100 && v > 99 ? 99 : v < 70 && v >= 69.5 ? loc(Math.floor(v * 10) / 10, 1) : v > 100 && v < 101 ? 101 : loc(v, 0)}%`;
  if (unit === "ms") return `${whole(v)} ms`;
  if (unit === "rps") return `${whole(v)}/s`;
  return loc(v, 1);
}

/** Human formatting for an engine value. Never computes: it only prints the stored value. */
export function fmt(value: number | null, unit: string, f: NumFormat = "auto", showUnit = true, state?: string): string {
  const st = stateText(state, unit);
  if (st) return st;
  if (value === null || value === undefined) return "—";
  if (!Number.isFinite(value)) return value > 0 ? "∞" : value < 0 ? "−∞" : "n/a";
  if (f === "short") return shortFmt(value, unit);
  if (f === "avail") return `${loc(value * 100, 4)}%`;
  if (MONEY_UNITS.has(unit)) return money(value, showUnit && (unit === "usd_per_month" || unit === "USD/month"));
  if (f === "plain") return loc(value, 2);
  const u = (s: string) => (showUnit ? ` ${s}` : "");
  switch (unit) {
    case "ms": return `${loc(value, 2, 2)}${u("ms")}`;
    case "rps": return `${loc(value, 2)}${u("req/s")}`;
    case "percent": case "%": return `${loc(value, 2)}%`;
    case "ratio": return loc(value, 4);
    case "s": return `${loc(value, 2)}${u("s")}`;
    case "minutes": return `${loc(value, 2)}${u("min")}`;
    case "messages": return `${loc(value, 2)}${u("msgs")}`;
    case "count": return loc(value, 0);
    case "factor": return `${loc(value, 2)}×`;
    case "kb": return `${loc(value, 2)}${u("KB")}`;
    case "gb": return `${loc(value, 2)}${u("GB")}`;
    case "gbps": return `${loc(value, 3)}${u("Gbps")}`;
    case "gb_per_month": return `${loc(value, 2)}${u("GB/mo")}`;
    case "requests_per_month": return `${loc(value, 0)}${u("req/mo")}`;
    default: return `${loc(value, 2)}${showUnit && unit ? ` ${unit}` : ""}`;
  }
}

export function fmtPv(pv: PValue, f: NumFormat = "auto", showUnit = true): string {
  return fmt(pv.value, pv.unit, f, showUnit, pv.state);
}

/** A difference between two figures: a share that goes from 40% to 60% rose by 20 points, not by 20%. */
export function signedDelta(value: number | null, unit: string): string {
  return unit === "percent" && value !== null ? `${signed(value, unit).replace(/%$/, "")} pts` : signed(value, unit);
}

/** A difference reported by compare(): sign + formatted magnitude. */
export function signed(value: number | null, unit: string): string {
  if (value === null || value === undefined) return "n/a";
  const s = fmt(Math.abs(value), unit);
  return value > 0 ? `+${s}` : value < 0 ? `−${s.replace(/^−/, "")}` : `±${s}`;
}

export const HEALTH_STYLE: Record<Health, { border: string; bg: string; bar: string; text: string; label: string; hex: string }> = {
  healthy: { border: "border-emerald-500", bg: "bg-emerald-50", bar: "bg-emerald-500", text: "text-emerald-700", label: "Healthy", hex: "#10b981" },
  warning: { border: "border-amber-500", bg: "bg-amber-50", bar: "bg-amber-500", text: "text-amber-700", label: "Near capacity", hex: "#f59e0b" },
  critical: { border: "border-red-500", bg: "bg-red-50", bar: "bg-red-500", text: "text-red-700", label: "Over capacity", hex: "#ef4444" },
  saturated_draining: { border: "border-blue-500", bg: "bg-blue-50", bar: "bg-blue-500", text: "text-blue-700", label: "Catching up", hex: "#3b82f6" },
  elastic: { border: "border-slate-400", bg: "bg-slate-50", bar: "bg-slate-400", text: "text-slate-600", label: "No limit", hex: "#94a3b8" },
  no_load: { border: "border-slate-300", bg: "bg-white", bar: "bg-slate-300", text: "text-slate-600", label: "Idle", hex: "#cbd5e1" },
};

export function healthStyle(h: string | undefined) {
  return HEALTH_STYLE[(h ?? "elastic") as Health] ?? HEALTH_STYLE.elastic;
}

export const VERDICT_STYLE: Record<Verdict, string> = {
  FEASIBLE: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  INFEASIBLE: "bg-rose-50 text-rose-700 ring-rose-200",
  INVALID: "bg-slate-100 text-slate-700 ring-slate-300",
};

/** The engine's verdict in plain words; the engine's own word stays in tooltips, the report and AI answers. */
export const VERDICT_WORD: Record<string, string> = { FEASIBLE: "Passes", INFEASIBLE: "Fails", INVALID: "Has errors" };

/** Parts are on the canvas, but no request reaches any of them yet: a design in the making, not one that fails. */
export const unfinished = (r: EngineResult, a: Architecture) => a.nodes.length > 0 && a.workload.rps > 0 && r.verdict !== "INVALID" && r.nodes.length > 0 && r.nodes.every((n) => !n.totalRps.value);

export function verdictStyle(v: string): string {
  return (VERDICT_STYLE as Record<string, string>)[v] ?? "bg-slate-100 text-slate-700 ring-slate-300";
}

/** The binding constraint: the first failed check (e.g. "budget"), or null. */
export function bindingCheck(r: EngineResult): string | null {
  if (r.verdict !== "INFEASIBLE") return null;
  const failed = r.checks.find((c) => !c.passed);
  if (failed) return failed.id;
  return r.feasibility.reasons.length ? "resilience" : null;
}

/** " of Orders DB or Payments": the parts a design does not survive losing a copy of. */
export const fragileNames = (r: EngineResult): string => {
  const names = (r.reliability.fragileNodeIds ?? []).map((id) => r.nodes.find((n) => n.nodeId === id)?.label ?? id);
  return names.length ? ` of ${names.length > 3 ? `${names.slice(0, 3).join(", ")} or ${names.length - 3} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names[0]}` : "";
};

/** The checks a run fails, in words: "Fails the capacity and budget checks." */
export function failsText(r: EngineResult): string {
  const names = r.checks.filter((c) => !c.passed && c.state !== "NOT_APPLICABLE").map((c) => ({ drain: "backlog", limits: "AWS limits", latency: "response-time" } as Record<string, string>)[c.id] ?? c.id);
  if (!names.length) return bindingCheck(r) === "resilience" ? `Does not survive losing one replica${fragileNames(r)}.` : "Every check passes.";
  return `Fails the ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} checks` : `${names[0]} check`}.`;
}

/** "INFEASIBLE: budget", "FEASIBLE", "INVALID". */
export function verdictText(r: EngineResult): string {
  const b = bindingCheck(r);
  return b ? `${r.verdict}: ${b}` : r.verdict;
}

/** The limits a run misses although it carries the load: "its latency limit (214.32 ms against 200 ms)". */
export function missedLimits(r: EngineResult, arch: Architecture): string {
  const n = (v: number | null) => (v === null ? "–" : v.toLocaleString("en-US"));
  const failed = new Set(r.checks.filter((c) => !c.passed && c.state !== "NOT_APPLICABLE").map((c) => c.id as string));
  const out: string[] = [];
  if (failed.has("latency")) out.push(`its latency limit (${n(r.checks.find((c) => c.id === "latency")!.limiting?.value ?? r.latency.mean.value)} ms against ${n(arch.constraints.maxLatencyMs)} ms)`);
  if (failed.has("budget")) out.push(`its budget (${money(r.monthlyCost.value, true)} against ${money(arch.constraints.budgetMonthlyUSD, true)})`);
  return out.join(" and ") || "a design rule";
}

/** With no peak set, every copy is billed all month; with one, copies that only the peak needs are billed for peak hours
 *  alone. More traffic can then cost less than today for that reason, which is no saving. */
export const billedLess = (today: EngineResult, r: EngineResult): boolean => {
  const peak = (x: EngineResult) => x.figures["input.peak_multiplier"]?.value ?? 1, was = today.monthlyCost.value, is = r.monthlyCost.value;
  if (is === null || was === null || peak(r) <= peak(today)) return false;
  if (is < was) return true;
  // today's own sizes keep today's billing at every level, so that the cost never falls as the traffic goes up
  const size = (x: EngineResult) => x.nodes.map((n) => `${n.nodeId} ${n.tierId} ${n.replicas}`).join();
  return today.costAlways.value === was && r.costAlways.value !== is && size(today) === size(r);
};
/** What a design costs against today's: one difference, the same on every screen. `kept` says that both have every copy
 *  on all month, because the hours of a peak alone would make more traffic look like a saving. */
export function costAgainst(today: EngineResult, r: EngineResult): { value: number | null; kept: boolean } {
  const kept = billedLess(today, r), c = compare(today, r);
  return { value: kept ? c.diffs.find((d) => d.figure === "total.cost.always")?.delta ?? null : c.cost.delta.value, kept };
}

/** Warnings that say that part of the traffic has nowhere to go: the design passes only because of what is missing. */
const GAPS: Record<string, string> = { COST_INCOMPLETE: "The cost is incomplete", CACHE_WITHOUT_STORE: "No data store is connected", READS_STOP_HERE: "Some reads have nowhere to go", WRITES_STOP_HERE: "Some writes have nowhere to go" };
export function gapOf(r: EngineResult): { title: string; issue: EngineResult["issues"][number] } | null {
  if (r.verdict !== "FEASIBLE") return null;
  const issue = r.issues.find((i) => GAPS[i.code]);
  if (issue) return { title: GAPS[issue.code], issue };
  // the part that requests come in through has no outgoing connection, so they start at whatever is behind it
  const door = r.nodes.some((n) => n.totalRps.value) ? r.nodes.find((n) => n.totalRps.value === 0 && /^(?:entry|gateway)$/.test(getType(n.type)?.role ?? "")) : undefined;
  return door ? { title: `${door.label} has no outgoing connection`, issue: { severity: "warning", code: "DOOR_NOT_CONNECTED", nodeId: door.nodeId, message: `Requests should come in through ${door.label}, but no connection takes them on from there.`, fix: "Connect it to the component that comes next." } } : null;
}
/** The parts that a cache could answer reads for from beside them: the callers of the cache read from them too. None when
 *  the cache is in front of something already. */
export function besideCache(arch: Architecture, cache: string): Architecture["nodes"] {
  if (getType(arch.nodes.find((n) => n.id === cache)?.type ?? "")?.trait !== "read_absorber" || arch.edges.some((e) => e.from === cache)) return [];
  const callers = new Set(arch.edges.filter((e) => e.to === cache && e.traffic !== "write").map((e) => e.from));
  return arch.nodes.filter((n) => getType(n.type)?.trait === "sink" && arch.edges.some((e) => e.to === n.id && callers.has(e.from) && e.traffic !== "write"));
}
/** Parts that no request reaches, although others are reached. */
export const unusedParts = (r: EngineResult) => (r.verdict === "INVALID" ? [] : r.nodes.filter((n) => n.totalRps.value === 0));

/** "Edge api~db" as its two parts are called on the canvas. */
export const plainEdges = (text: string, nodes: { id: string; label?: string }[]) =>
  text.replace(/\b[Ee]dge (\S+?)(?:~|->)([^\s:,]+)/g, (all, a: string, b: string) => { const n = (id: string) => nodes.find((x) => x.id === id)?.label; return n(a) && n(b) ? `The connection from ${n(a)} to ${n(b)}` : all; });

/** Node ids named by a failed check. */
export function limitNodeIds(r: EngineResult): Set<string> {
  return new Set(limitReasons(r).keys());
}

/** The engine names a part as "Label (id)": the id is for the export, not for reading. */
export const plainNames = (text: string, nodes: { id?: string; nodeId?: string; label?: string }[]) => nodes.reduce((x, n) => x.replaceAll(`${n.label} (${n.id ?? n.nodeId})`, n.label ?? ""), text);

/** Parts that requests are taken to start at only because nothing leads to them, in a design that has a real way in. */
export function strayEntries(a: Architecture): Architecture["nodes"] {
  const into = new Set(a.edges.map((e) => e.to)), out = new Set(a.edges.map((e) => e.from));
  const door = (n: Architecture["nodes"][number]) => ["entry", "gateway", "realtime"].includes(getType(n.type)?.role ?? "") || getType(n.type)?.id === "cdn" || !!n.entryShare;
  if (!a.nodes.some((n) => door(n) && out.has(n.id) && !into.has(n.id))) return [];
  return a.nodes.filter((n) => !into.has(n.id) && out.has(n.id) && !door(n) && getType(n.type)?.role !== "security");
}

const LIMIT_WORD: Record<string, string> = { capacity: "Most overloaded", drain: "Backlog does not clear", latency: "Slowest", limits: "Over an AWS limit", budget: "Highest cost" };
/** The parts a failed check names, each with what it is the worst at. The load checks come first. */
export function limitReasons(r: EngineResult, survive = false): Map<string, string> {
  const out = new Map<string, string>();
  // the fullest part of all is the one called so, whether callers wait for it or its queue does
  if (overloadedRun(r)) { const top = fullest(r); if (top?.health === "critical") out.set(top.nodeId, LIMIT_WORD.capacity); }
  for (const c of r.checks) if (!c.passed && c.limiting?.nodeId && !(c.id === "capacity" && out.size) && !out.has(c.limiting.nodeId)) out.set(c.limiting.nodeId, LIMIT_WORD[c.id] ?? "At its limit");
  // too slow, and no part is named by the check: the one that takes the most of the slowest route
  if (!out.size && r.checks.some((c) => c.id === "latency" && !c.passed)) {
    const path = new Set(markedPath(r).ids), slow = r.nodes.filter((n) => path.has(n.nodeId) && n.latency.value !== null).sort((a, b) => b.latency.value! - a.latency.value!)[0];
    if (slow) out.set(slow.nodeId, LIMIT_WORD.latency);
  }
  if (survive && r.reliability.resilient === false) for (const id of r.reliability.fragileNodeIds ?? []) if (!out.has(id)) out.set(id, r.reliability.spofNodeIds.includes(id) ? "Only replica" : "No spare replica");
  return out;
}

/** The part with the least room left. One that works through a backlog after the peak is left out: running full is
 *  how it catches up, not a sign that it is overloaded. */
export function fullest(r: EngineResult) {
  // a part too full only because its queue never clears counts: that is what fails
  const carries = r.checks.every((c) => (c.id !== "capacity" && c.id !== "drain") || c.passed);
  return r.nodes.filter((n) => n.utilisation?.value != null && n.health !== "saturated_draining" && !(carries && n.health === "critical")).sort((a, b) => b.utilisation!.value! - a.utilisation!.value!)[0];
}

export function download(filename: string, data: string | Blob, mime = "application/json") {
  const blob = typeof data === "string" ? new Blob([data], { type: mime }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* fall through */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}

/** A tier as people read it, from the price chart ("Small · 1 vCPU, 2 GB", "t4g.micro: 2 vCPU, 1 GB"), not its id
 *  ("compute_small"). Falls back to the engine's tier name. */
export function tierLabel(id: string): string {
  const p = getPrice(id) ?? getPrice(resolveTier(id));
  if (!p) return tierName(id);
  const suffix = p.id.split(".").slice(1).join(".");
  const word = /^(small|medium|large|replica)$/.test(suffix) ? suffix[0].toUpperCase() + suffix.slice(1) : null;
  return word && !/^(Small|Medium|Large)\b/.test(p.size) ? `${word} · ${p.size}` : p.size;
}

/** The engine's terms in the interface's words. "Read replica" is what AWS calls it, so it stays. */
const WORDS: [RegExp, string][] = [
  [/\bworst-path latency\b/g, "latency"], [/\bworst path\b/gi, "slowest route"],
  [/\bWorst-path latency\b/g, "Latency"], [/\bHighest sync utilisation\b/g, "Busiest component"], [/\bMean service time per request\b/g, "Average request"],
  [/, so its latency has no limit\b/g, ", so the backlog keeps growing"], [/\bEvery component's utilisation is\b/g, "Every component is"], [/\bsync utilisation\b/g, "utilization"], [/\butilisation\b/g, "utilization"],
  [/\bINFEASIBLE\b/g, "failing"], [/\bFEASIBLE\b/g, "working"], [/\brps\b/gi, "requests/s"],
];

/** Engine text as people read it: tier ids ("the sql_medium tier") become names ("the Medium · 2 vCPU, 8 GB tier"), and
 *  its terms the interface's words. */
export function humanTiers(text: string): string {
  for (const [re, to] of WORDS) text = text.replace(re, to);
  return text.replace(/\b[a-z][a-z0-9]*(?:[_.][a-z0-9]+)+\b/g, (w) => (getPrice(w) ?? getPrice(resolveTier(w)) ? tierLabel(w) : w));
}

/** A change described for people: the engine's description with tier ids made readable. */
export function describeChange(m: Mutation, arch: Architecture): string {
  return humanTiers(describeMutation(m, arch));
}

/** The load checks fail: a part is over capacity, or a backlog does not clear in time. */
export const overloadedRun = (r: EngineResult) => r.verdict === "INVALID" || r.checks.some((c) => (c.id === "capacity" || c.id === "drain") && c.state !== "NOT_APPLICABLE" && !c.passed);

/** today in ISO form, by the visitor's clock */
export const today = (): string => new Date().toISOString().slice(0, 10);

/** The highest utilization a component may reach, as the engine applies it: the design's own limit, or its profile's. */
export const utilizationLimit = (a: Architecture): number => a.constraints.maxUtilisation ?? (a.profile === "production" ? PRODUCTION.targetUtilisation.value : 0.95);
