// The runs of one question, the handles that stand for their figures in prose, and the decision report. Every figure a
// sentence may cite is registered here, from an engine result.
import { type GateContext, checkGate, figureToken, formatValue } from "./grounding";
import type { RunInfo } from "./meaning";
import { breathe } from "./turn";
import { finishPausing, runEngineWork, planningCost, applyMutation, balancerFeedsQueue, compare, confidenceFigures, confidencePaused, describeMutation, givesUpConsistency, listMutations, mutationId, nodePasses, parseMutationId, runEngine, staleParts, tierName, typeAdded, isCheaper } from "@systemcraft/engine";
import { type Attributes, costBasis, costBasisText, getType } from "@systemcraft/knowledge";
import type { AnswerRun, Architecture, DecisionReport, EngineResult, Mutation, ScenarioRequest, ScenarioStep, TokenRef, Verdict } from "@systemcraft/shared";

/** What the meaning rules need to know about a run. */
export const runInfo = (label: string, arch: Architecture, r: EngineResult): RunInfo => ({
  label, cost: r.monthlyCost.value, time: r.latency.mean.value, failed: r.checks.filter((c) => !c.passed).map((c) => c.id),
  peak: r.figures["input.peak_multiplier"]?.value ?? undefined, busiest: busiestParts(r),
  full: arch.nodes.filter((n) => !nodePasses(r, n.id, arch.workload.completionWindowMin ?? 60)).map((n) => n.id),
  kinds: new Map(arch.nodes.map((n) => [n.id, getType(n.type)?.id ?? n.type])), types: arch.nodes.map((n) => getType(n.type)?.id ?? n.type),
  ...(typeof r.reliability?.resilient === "boolean" ? { resilient: r.reliability.resilient } : {}),
});

/** A run's name, written by code from its steps. The LLM never names a run: a free-text label reached the report and
 *  the run list without passing the gate (for example "Scaled: just $50 more, 99.99% uptime"). */
export function stepsLabel(base: Architecture, steps: ScenarioStep[], sizing: ScenarioRequest["sizing"]): string {
  const parts: string[] = [];
  let cur = base;
  const name = (id: string) => cur.nodes.find((n) => n.id === id)?.label ?? id;
  for (const st of steps) {
    if (st.kind === "surge") parts.push(`${st.level}× surge`);
    else if (st.kind === "billing") parts.push(st.mode === "always" ? "peak capacity billed all month" : "peak capacity billed during peaks");
    else if (st.kind === "transfer") parts.push(st.on ? "data sent out on" : "data sent out off");
    else if (st.kind === "scale") parts.push(`resize ${name(st.node)} (${st.direction === "vertical" ? "larger instance" : st.direction === "horizontal" ? "more replicas" : "cheapest"})`);
    else if (st.kind === "mutation") {
      const m = parseMutationId(st.id);
      if (!m) continue;
      parts.push(describeMutation(m, cur));
      const ap = applyMutation(cur, m);
      if (ap.ok) cur = ap.arch;
    }
  }
  if (typeof sizing === "string" && sizing !== "none") parts.push(sizing === "repair" ? "resized to cope" : "sized to the cheapest that passes");
  const t = parts.join(", ") || "As it is";
  return (t.charAt(0).toUpperCase() + t.slice(1)).slice(0, 120);
}


export interface WsRun { alias: string; label: string; arch: Architecture; result: EngineResult; mutations: Mutation[] }

/** The parts that use most of their capacity: more than one when they are equally busy, none when no part has a limit. */
export function busiestParts(r: EngineResult): string[] {
  const u = (n: EngineResult["nodes"][number]) => n.utilisation?.value ?? n.utilisationSync?.value ?? -1;
  const top = Math.max(-1, ...r.nodes.map(u));
  return top < 0 ? [] : r.nodes.filter((n) => u(n) === top).map((n) => n.nodeId).sort();
}

/** The parts that are not strongly consistent in any of the designs. */
function weakParts(designs: Architecture[]): Set<string> {
  const strong = new Set<string>(), weak = new Set<string>();
  for (const a of designs) for (const n of a.nodes) { const c = getType(n.type)?.attributes.consistency; if (c === "strong") strong.add(n.id); else if (c && c !== "not_applicable") weak.add(n.id); }
  return new Set([...weak].filter((id) => !strong.has(id)));
}

/** A design whose labels cannot be read as tokens. */
export const safeLabels = (a: Architecture): Architecture => (a.nodes.some((n) => /[{}]/.test(n.label ?? "")) ? { ...a, nodes: a.nodes.map((n) => ({ ...n, label: (n.label ?? "").replace(/[{}]/g, "") || n.id })) } : a);

/** the question says what must be right ("never double-sold", "consistency for bookings"), and not only that no read may be old */
const ABOUT_ONE_THING = /\b(?:double|over)[\s-]?(?:s[eo]l[ld]\w*|book\w*|charg\w*|sp[ae]n[dt]\w*)|\btwice\b|\bconsisten(?:t|cy)\s+(?:for|of|on|in|across)\s+(?:the\s+|our\s+)?(?!reads?\b|data\b|every)[a-z]+/i;
/** data that is read far more than it changes, and that nothing is sold or booked against */
const REFERENCE_DATA = /\b(?:catalog(?:ue)?s?|articles?|images?|photos?|thumbnails?|media|menus?|static|assets?|content|profiles?|descriptions?|pages?|config\w*|settings?|translations?)\b/i;

export class Workspace {
  runs = new Map<string, WsRun>();
  handles: Record<string, TokenRef> = {};
  mutationHandles = new Map<string, Mutation>();
  private banned: string[] = [];
  /** Every change that may be made to the design as it stands. */
  changes(): Mutation[] { return listMutations(this.base).filter((m) => !balancerFeedsQueue(this.base, m) && !this.banned.includes(typeAdded(m) ?? "")); }
  private nf = 0; private nc = 0; private nextAlias = 0;
  public base: Architecture;
  constructor(design: Architecture) {
    const base = (this.base = safeLabels(design));
    const baseRun = this.addRun("base", "The current design", base, []);
    const r = baseRun.result;
    // up to 30 structural changes: failing nodes first, then worst-path nodes, then costliest, then mutation ID
    const failing = new Set(r.checks.flatMap((c) => (c.limiting?.nodeId ? [c.limiting.nodeId] : [])));
    const onPath = new Set(r.latency.criticalPath);
    const costRank = new Map([...r.nodes].sort((a, b) => (b.monthlyCost.value ?? 0) - (a.monthlyCost.value ?? 0)).map((n, i) => [n.nodeId, i]));
    const nodeOf = (m: Mutation) => (m.kind === "insert_cache" ? m.before : m.kind === "insert_queue" ? m.edge.split("~")[1] : "node" in m ? (m.node as string) : "");
    const rank = (m: Mutation) => [failing.has(nodeOf(m)) ? 0 : 1, onPath.has(nodeOf(m)) ? 0 : 1, costRank.get(nodeOf(m)) ?? 99];
    const ms = listMutations(base).filter((m) => !balancerFeedsQueue(base, m)).sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (mutationId(a) < mutationId(b) ? -1 : 1); }).slice(0, 30);
    ms.forEach((m, i) => { const h = `m${i + 1}`; this.mutationHandles.set(h, m); this.handles[h] = { kind: "mutation", text: describeMutation(m, base) }; });
  }
  /** A workspace that also knows how sure the base verdict is (engine confidence(): seeded from the run hash), as figures
   *  to cite. That takes a few hundred engine runs, so other requests are answered in between. */
  static async open(design: Architecture): Promise<Workspace> {
    const ws = new Workspace(design), base = ws.runs.get("base")!;
    const conf = await confidencePaused(ws.base, breathe, {}, base.result);
    if (conf) base.result = { ...base.result, figures: { ...base.result.figures, ...confidenceFigures(conf, base.result.runId) } };
    return ws;
  }
  /** set when the question needs strong consistency: an option that gives it up is not recommended */
  keepConsistent = false;
  /** the options a code-written answer lists, for the check of its "every option"; a model's answer sets none */
  listed: string[] | null = null;
  /** the question asks which option is the faster one */
  asksSpeed = false;
  /** the question as it was asked */
  question = "";
  /** set when the question itself names a budget or a response-time limit, which the runs are then held to */
  limitsAsked = false;
  /** Caches whose name says they hold reference data ("Package catalogue cache"), which the question does not name: an
   *  answer about bookings that must be current does not turn on them. Any other cache in front of a store counts. */
  otherCaches(arch: Architecture): string[] {
    const caches = staleParts(arch).caches, asks = REFERENCE_DATA.test(this.question) || !ABOUT_ONE_THING.test(this.question);
    return asks ? [] : arch.nodes.filter((n) => caches.includes(n.id) && this.base.nodes.some((b) => b.id === n.id) && REFERENCE_DATA.test(n.label ?? "")).map((n) => n.id);
  }
  /** Whether a run may answer with old data: through a cache, a store that is not strongly consistent, or a queue that a
   *  change put ahead of the store. */
  weakens(alias: string): boolean { const r = this.runs.get(alias)!, s = staleParts(r.arch), other = this.otherCaches(r.arch); return s.caches.filter((id) => !other.includes(id)).length + s.stores.length + s.copies.length > 0 || r.mutations.some((m) => givesUpConsistency(this.base, m) && !(m.kind === "insert_cache")); }
  /** The legal changes numbered as the model was shown them, so that {{m1}} in its reasons names the same change. */
  numberChanges(legal: { id: string; description: string }[]): void {
    this.mutationHandles.clear();
    for (const h of Object.keys(this.handles)) if (this.handles[h].kind === "mutation") delete this.handles[h];
    legal.forEach((l, i) => { const m = parseMutationId(l.id); if (m) this.mutationHandles.set(`m${i + 1}`, m); this.handles[`m${i + 1}`] = { kind: "mutation", text: l.description }; });
  }
  /** A handle for a change, listed or not. */
  changeHandle(m: Mutation, on: Architecture): string {
    const id = mutationId(m), known = [...this.mutationHandles].find(([, x]) => mutationId(x) === id)?.[0];
    if (known) return known;
    // the next free number: some may have been taken off the list
    let n = 1;
    while (this.handles[`m${n}`]) n++;
    const h = `m${n}`;
    this.mutationHandles.set(h, m);
    this.handles[h] = { kind: "mutation", text: describeMutation(m, on) };
    return h;
  }
  get refused(): string[] { return this.banned; }
  isBanned(type: string): boolean { return this.banned.includes(type); }
  /** Take changes that add or move to one of these component types off the list. */
  forbid(types: string[]): void {
    this.banned = types;
    for (const [h, m] of [...this.mutationHandles]) if (types.includes(typeAdded(m) ?? "")) { this.mutationHandles.delete(h); delete this.handles[h]; }
  }
  alias(): string { const a = "abcdefghijklmnopqrstuvwxyz"[this.nextAlias++] ?? `r${this.nextAlias}`; return a; }
  addRun(alias: string, label: string, arch: Architecture, mutations: Mutation[]): WsRun { return this.keep({ alias, label, arch, result: runEngine(arch), mutations }); }
  /** The same, in steps, so that a server gets to other requests in between. */
  async run(alias: string, label: string, arch: Architecture, mutations: Mutation[]): Promise<WsRun> { return this.keep({ alias, label, arch, result: await finishPausing(runEngineWork(arch), breathe), mutations }); }
  private keep(run: WsRun): WsRun { this.runs.set(run.alias, run); return run; }
  figureHandle(alias: string, figure: string): string | null {
    const r = this.runs.get(alias);
    const f = r?.result.figures[figure];
    if (!f) return null;
    for (const [h, t] of Object.entries(this.handles)) if (t.kind === "figure" && t.run === alias && t.figure === figure) return h;
    const h = `f${++this.nf}`;
    this.handles[h] = figureToken(alias, f);
    return h;
  }
  cmpHandle(t: TokenRef): string { const h = `cmp${++this.nc}`; this.handles[h] = t; return h; }
  gateCtx(): GateContext {
    const nodes = new Map<string, string>();
    for (const r of this.runs.values()) for (const n of r.arch.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n.label || n.id);
    return { handles: this.handles, nodes, runs: new Map([...this.runs].map(([a, r]) => [a, r.result.verdict])),
      runInfo: new Map([...this.runs].map(([a, r]) => [a, runInfo(r.label, r.arch, r.result)])),
      weak: weakParts([...this.runs.values()].map((r) => r.arch)), ...(this.listed ? { listed: this.listed } : {}) };
  }
  /** The summary table the LLM is shown for one run: every row has a handle. */
  summary(alias: string): string {
    const r = this.runs.get(alias)!.result;
    const ids = ["input.rps", "input.read_pct", "input.payload_kb", "input.peak_multiplier", "input.budget", "input.max_latency", "total.cost", "total.cost.always", "total.cost.during_peak", "total.cost.transfer", "path.worst.latency", "path.expected.latency", "check.capacity.max_utilisation", "check.drain.max_minutes", "check.budget.headroom", "check.latency.headroom"];
    const notHealthy = r.nodes.filter((n) => n.health !== "healthy").map((n) => n.nodeId);
    const costly = [...r.nodes].sort((a, b) => (b.monthlyCost.value ?? 0) - (a.monthlyCost.value ?? 0)).slice(0, 5).map((n) => n.nodeId);
    const baseRes = this.runs.get("base")!.result;
    const changed = r.nodes.filter((n) => { const b = baseRes.nodes.find((x) => x.nodeId === n.nodeId); return !b || b.tierId !== n.tierId || b.replicas !== n.replicas || b.type !== n.type; }).map((n) => n.nodeId);
    const listed = [...new Set([...notHealthy, ...r.latency.criticalPath, ...costly, ...changed])].slice(0, 20);
    for (const id of listed) for (const s of ["load", "utilisation.sync", "utilisation.buffered", "latency", "cost", "replicas", "hit_ratio", "storage_gb", "backlog.peak", "drain.minutes", "lag.peak"]) ids.push(`node.${id}.${s}`);
    ids.push("confidence.pass_pct", "confidence.at_risk_util", "confidence.repair_cost.p50", "confidence.repair_cost.p90");
    const lines = [`Run ${alias} (${this.runs.get(alias)!.label}): verdict ${r.verdict}; failed checks: ${r.checks.filter((c) => !c.passed).map((c) => c.id).join(", ") || "none"}`];
    for (const id of ids) {
      if (!r.figures[id]) continue;
      const h = this.figureHandle(alias, id)!;
      lines.push(`${h} | ${id} | ${this.handles[h].text}${id.startsWith("confidence.repair_cost.") ? ` (the whole monthly bill once resized to keep passing, ${id.endsWith("p50") ? "at the median" : "at the high end"})` : ""}`);
    }
    const nodesLine = r.nodes.filter((n) => listed.includes(n.nodeId)).map((n) => `${n.nodeId} ${n.type} ${tierName(n.tierId)} ×${n.replicas} ${n.health}`).join("; ");
    lines.push(`Listed nodes: ${nodesLine}`);
    return lines.join("\n");
  }
  answerRun(alias: string): AnswerRun {
    const w = this.runs.get(alias)!;
    const r = w.result;
    return {
      alias, label: w.label, runId: r.runId, runHash: r.runHash, verdict: r.verdict, mutations: w.mutations.map(mutationId),
      totalCost: r.monthlyCost.value, totalCostAlways: r.costAlways.value, worstLatency: r.latency.mean.value, worstLatencyState: r.latency.mean.state ?? "OK",
      failedChecks: r.checks.filter((c) => !c.passed).map((c) => c.id),
    };
  }
}

export function compareTokens(ws: Workspace, a: string, b: string) {
  const ra = ws.runs.get(a)!.result, rb = ws.runs.get(b)!.result;
  const c = compare(ra, rb);
  const rows: { handle: string; figure: string; direction: string; text: string }[] = [];
  for (const d of c.diffs) {
    if (d.direction !== "up" && d.direction !== "down") continue;
    if (!/^(total\.|path\.|check\.|node\.[^.]+\.(cost|utilisation\.sync|latency|replicas|backlog\.peak|drain\.minutes)$)/.test(d.figure)) continue;
    const sign = (d.delta as number) > 0 ? "+" : "−";
    const text = d.unit === "usd_per_month" ? `${sign}${formatValue(Math.abs(d.delta as number), d.unit)}`
      : d.unit === "percent" ? `${sign}${Math.abs(d.delta as number).toFixed(2)} percentage points` : `${sign}${formatValue(Math.abs(d.delta as number), d.unit)}`;
    const h = ws.cmpHandle({ kind: "comparison", run: `${a}→${b}`, figure: d.figure, value: d.delta, unit: d.unit, text });
    rows.push({ handle: h, figure: d.figure, direction: d.direction, text });
  }
  return { cmp: c, rows };
}


export function buildReport(ws: Workspace, options: string[], recommended: string | null): DecisionReport {
  const ref = ws.runs.get(options[0])!;
  const headline = ["total.cost", "total.cost.always", "path.worst.latency", "path.expected.latency", "check.capacity.max_utilisation", "check.budget.headroom", "check.latency.headroom"];
  const changedNodes = new Set<string>();
  for (const o of options.slice(1)) {
    const r = ws.runs.get(o)!.result;
    for (const n of r.nodes) { const b = ref.result.nodes.find((x) => x.nodeId === n.nodeId); if (!b || b.tierId !== n.tierId || b.replicas !== n.replicas || b.type !== n.type) changedNodes.add(n.nodeId); }
    for (const n of ref.result.nodes) if (!r.nodes.some((x) => x.nodeId === n.nodeId)) changedNodes.add(n.nodeId);
  }
  const figs = [...headline];
  for (const id of [...changedNodes].sort()) figs.push(`node.${id}.cost`, `node.${id}.utilisation.sync`, `node.${id}.latency`);
  const labelOf = (f: string) => ({ "total.cost": "Total cost", "total.cost.always": "Total cost, billed all month", "path.worst.latency": "Worst-path latency", "path.expected.latency": "Mean service time per request", "check.capacity.max_utilisation": "Highest sync utilisation", "check.budget.headroom": "Budget headroom", "check.latency.headroom": "Latency headroom" } as Record<string, string>)[f]
    ?? f.replace(/^node\.([^.]+)\.(.+)$/, (_m, id: string, k: string) => `${options.map((o) => ws.runs.get(o)!.result.nodes.find((n) => n.nodeId === id)?.label).find(Boolean) ?? id}: ${k.replace("utilisation.sync", "sync utilisation")}`);
  const moved = new Map(options.slice(1).map((o) => [o, new Map(compare(ref.result, ws.runs.get(o)!.result).diffs.map((d) => [d.figure, d]))]));
  const rows = figs.filter((f) => options.some((o) => ws.runs.get(o)!.result.figures[f])).map((f) => {
    const values: DecisionReport["rows"][number]["values"] = {};
    const against: DecisionReport["rows"][number]["against"] = {};
    for (const o of options) {
      const p = ws.runs.get(o)!.result.figures[f];
      values[o] = p ? { value: p.value, unit: p.unit, state: p.state ?? "OK" } : { value: null, unit: "", state: "NOT_APPLICABLE" };
    }
    for (const o of options.slice(1)) {
      const d = moved.get(o)!.get(f);
      against[o] = d ? { direction: d.direction, delta: d.delta } : { direction: "n/a", delta: null };
    }
    return { figure: f, label: labelOf(f), values, against };
  });
  const profiles: DecisionReport["profiles"] = {};
  for (const o of options) {
    const r = ws.runs.get(o)!;
    profiles[o] = r.arch.nodes.filter((n) => { const b = ref.arch.nodes.find((x) => x.id === n.id); return !b || b.type !== n.type || o === options[0]; })
      .filter((n) => options.slice(1).some((x) => { const other = ws.runs.get(x)!.arch.nodes.find((y) => y.id === n.id); const b0 = ref.arch.nodes.find((y) => y.id === n.id); return !other || !b0 || other.type !== b0.type; }))
      .map((n) => ({ node: n.id, label: n.label || n.id, type: n.type, attributes: { ...(getType(n.type)?.attributes ?? {}) } as Record<string, string> }));
  }
  const limiting: DecisionReport["limiting"] = {};
  for (const o of options) { const c = ws.runs.get(o)!.result.checks.find((x) => !x.passed); limiting[o] = c ? `${c.id}: ${c.limiting?.figure ?? ""}` : null; }
  return {
    basis: costBasisText(costBasis(ref.arch.profile, ref.arch.workload.includeTransferOut), new Date().toISOString().slice(0, 10)),
    options, labels: Object.fromEntries(options.map((o) => [o, ws.runs.get(o)!.label])), verdicts: Object.fromEntries(options.map((o) => [o, ws.runs.get(o)!.result.verdict])) as Record<string, Verdict>,
    recommended, rows, profiles, limiting,
  };
}

/** GG7: the recommended run is one of the options, and feasible whenever any option is. */
export function gg7(ws: Workspace, options: string[], recommended: string | null): boolean {
  if (recommended === null) return !options.some((o) => ws.runs.get(o)?.result.verdict === "FEASIBLE");
  if (!options.includes(recommended)) return false;
  // the question needs strong consistency: an option that gives it up is not recommended while another passes with it
  if (ws.keepConsistent && ws.weakens(recommended) && options.some((o) => ws.runs.get(o)!.result.verdict === "FEASIBLE" && !ws.weakens(o))) return false;
  const anyFeasible = options.some((o) => ws.runs.get(o)!.result.verdict === "FEASIBLE");
  return !anyFeasible || ws.runs.get(recommended)!.result.verdict === "FEASIBLE";
}

/** The price to plan for is over the budget, though the total that counts extra copies only at peaks is within it. */
export const planOverBudget = (ws: Workspace, alias: string): boolean => { const r = ws.runs.get(alias)!, b = r.arch.constraints.budgetMonthlyUSD; return b != null && (planningCost(r.result) ?? 0) > b; };

export const cheapestFeasible = (ws: Workspace, options: string[]) =>
  options.filter((o) => ws.runs.get(o)!.result.verdict === "FEASIBLE" && !(ws.keepConsistent && ws.weakens(o))).sort((a, b) => Number(planOverBudget(ws, a)) - Number(planOverBudget(ws, b)) || (planningCost(ws.runs.get(a)!.result) ?? Infinity) - (planningCost(ws.runs.get(b)!.result) ?? Infinity) || (a < b ? -1 : 1))[0] ?? null;

/** What the pick is the cheapest by. Its total can be above another's when that other one must keep its peak copies all month. */
export const cheapestWords = (ws: Workspace, options: string[], pick: string): string => {
  const total = (a: string) => ws.runs.get(a)!.result.monthlyCost.value;
  return options.some((o) => o !== pick && ws.runs.get(o)!.result.verdict === "FEASIBLE" && isCheaper(total(o), total(pick))) ? "The option with the lowest price to plan for that passes every check" : "The cheapest option that passes every check";
};

// ---- qualitative trade-offs: what a change of component type gives and costs beyond money and speed ----
export const RANK: Record<string, number> = { low: 0, medium: 1, high: 2 };

export const word = (v: string) => v.replace(/_/g, " ");

export function attributePhrase(attr: keyof Attributes, from: string, to: string): string | null {
  if (from === to || from === "not_applicable" || to === "not_applicable") return null;
  switch (attr) {
    case "consistency": return from === "strong" ? `gives up strong consistency (${word(to)} instead)` : to === "strong" ? "gains strong consistency" : `consistency becomes ${word(to)}`;
    case "ops_effort": return RANK[to] < RANK[from] ? `needs less day-to-day operations work (${word(from)} to ${word(to)})` : `needs more day-to-day operations work (${word(from)} to ${word(to)})`;
    case "schema_rigidity": return to === "flexible" ? "trades a fixed schema for a flexible one" : "needs a fixed schema";
    case "vendor_lock_in": return RANK[to] > RANK[from] ? `ties the design more to one vendor (lock-in ${word(from)} to ${word(to)})` : `reduces vendor lock-in (${word(from)} to ${word(to)})`;
    case "cold_start": return to === "possible" ? "may have cold starts" : "has no cold starts";
  }
}

export const ATTR_ORDER: (keyof Attributes)[] = ["consistency", "schema_rigidity", "ops_effort", "vendor_lock_in", "cold_start"];

/** The qualitative trade-offs between run a and run b, in words and node tokens only (so they pass the gate): each
 *  part whose component type changed, each part that b adds, and whether each survives losing a replica. */
export function tradeoffs(ws: Workspace, a: string, b: string, names: [string, string] = ["the first option", "The second option"]): string[] {
  const ra = ws.runs.get(a)!, rb = ws.runs.get(b)!;
  const out: string[] = [];
  const stale = new Set(staleParts(rb.arch).caches);
  // a store with a cache in front of it: what the store itself promises is not what a reader sees
  const cacheOf = (id: string) => rb.arch.edges.find((e) => e.to === id && stale.has(e.from))?.from;
  for (const n of rb.arch.nodes) {
    const before = ra.arch.nodes.find((x) => x.id === n.id);
    const to = getType(n.type);
    if (!to) continue;
    if (before && before.type !== n.type) {
      const from = getType(before.type);
      if (!from) continue;
      const cache = cacheOf(n.id);
      const ps = ATTR_ORDER.map((k) => (k === "consistency" && cache && to.attributes[k] === "strong" && from.attributes[k] !== "strong" ? `its own replica is strongly consistent, but {{node:${cache}}} in front of it may still answer with old data` : attributePhrase(k, from.attributes[k], to.attributes[k]))).filter((x): x is string => !!x);
      // migration effort: a datastore that changes type needs its data moved; the engine does not price that work
      const migrate = from.role === "datastore" || to.role === "datastore"
        ? "migration: the stored data must be exported, transformed, backfilled and cut over, with the access code rewritten for the new store (work the monthly cost does not include)"
        : "migration: a redeploy of this component, with no stored data to move";
      out.push(`{{node:${n.id}}} as ${to.label} instead of ${from.label}: ${[...ps, migrate].join("; ")}.`);
    } else if (!before) {
      const at = to.attributes;
      const ps = [at.consistency !== "not_applicable" ? `${word(at.consistency)} consistency` : null, `${word(at.ops_effort)} operations effort`, `${word(at.vendor_lock_in)} vendor lock-in`, at.cold_start === "possible" ? "possible cold starts" : null].filter(Boolean);
      out.push(`Adds {{node:${n.id}}} (${to.label})${to.trait === "buffer" ? ", so callers no longer wait for the component behind it" : ""}: ${ps.join(", ")}.`);
    }
  }
  // a store that copies its data answers reads from the copies, which follow the primary a moment later
  for (const n of rb.arch.nodes) {
    const t = getType(n.type), had = ra.arch.nodes.find((x) => x.id === n.id);
    if (t?.replica && n.tier.replicas > 1 && !(had && getType(had.type)?.replica && had.tier.replicas > 1))
      out.push(`{{node:${n.id}}} gets read replicas: they answer reads and can take over when the primary fails, but a replica follows the primary a moment later, so a read that must be current has to go to the primary, and every write still does.`);
    // the last spare copy taken away
    if (had && getType(had.type)?.id === t?.id && had.tier.replicas > 1 && n.tier.replicas === 1 && t && !t.fixedTier && rb.result.reliability.spofNodeIds.includes(n.id))
      out.push(`{{node:${n.id}}} has no spare replica any more, so losing it stops the requests that need it.`);
  }
  for (const n of rb.arch.nodes) if (getType(n.type)?.role === "entry" && getType(ra.arch.nodes.find((x) => x.id === n.id)?.type ?? "")?.role === "gateway") out.push(`A gateway also checks who is calling and limits how often: with {{node:${n.id}}} as a load balancer, that work moves into the services behind it.`);
  // a cache taken out: what the reader gets back
  for (const n of ra.arch.nodes) if (!rb.arch.nodes.some((x) => x.id === n.id) && staleParts(ra.arch).caches.includes(n.id)) {
    const weak = staleParts(rb.arch), behind = ra.arch.edges.filter((e) => e.from === n.id).map((e) => e.to);
    out.push(`Without {{node:${n.id}}}, ${behind.some((x) => weak.stores.includes(x)) ? "every read goes to the store, which is still not strongly consistent" : "every read comes from the store itself, so none returns old data"}. There is also one component fewer to run, and the store carries all the reads.`);
  }
  const sa = ra.result.reliability.resilient, sb = rb.result.reliability.resilient;
  if (sa !== null && sb !== null && sa !== sb) out.push(`${names[1]} ${sb ? "survives" : "no longer survives"} losing a replica of any component; ${names[0]} ${sb ? "does not" : "does"}.`);
  return out;
}

/** A run's name for prose: the surge level in it ("4×") is cited as that run's peak-multiplier figure, because a number
 *  typed into prose is refused by the gate, code-written or not. */
export function proseLabel(ws: Workspace, alias: string): string {
  const run = ws.runs.get(alias)!, h = ws.figureHandle(alias, "input.peak_multiplier");
  // a part's own name may hold a digit or a number word ("Aurora PostgreSQL 16"): it is cited as the part it is
  const parts = [...run.arch.nodes, ...ws.base.nodes].map((n) => ({ id: n.id, label: n.label ?? "" })).filter((n) => n.label.length > 1).sort((a, b) => b.label.length - a.label.length);
  const keep: string[] = [];
  let text = run.label;
  for (const n of parts) text = text.split(n.label).join(`\u0001${keep.push(`{{node:${n.id}}}`) - 1}\u0002`);
  text = text.replace(/(?<!\u0001)\b\d+(?:\.\d+)?×/g, (m) => (h ? `{{${h}}}` : m)).replace(/\u0001(\d+)\u0002/g, (_, i) => keep[Number(i)]);
  // anything else the gate would stop (a name typed by the user, such as "Option 5") is cited as the run itself
  return checkGate(text, ws.gateCtx()).ok ? text : `{{run:${alias}}}`;
}
