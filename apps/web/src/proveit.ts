// "Prove it" worksheet: every key figure of a run written out as arithmetic with the numbers filled in, and each one
// re-checked here, outside the engine, with plain arithmetic. A line is "checked" only when the recomputed value matches
// the engine's figure; otherwise it is shown as documented (formula and inputs) and counted separately.
import type { Architecture, EngineResult, PValue } from "@systemcraft/shared";
import type { ConfidenceResult } from "@systemcraft/engine";
import { numberFormat } from "./format";

export interface ProofLine {
  label: string;
  /** the arithmetic with numbers in place, e.g. "20 ÷ (1 − 0.8)" */
  expr: string;
  /** the engine's figure, formatted */
  value: string;
  /** true: recomputed and matches; false: recomputed and differs; null: not recomputable here */
  ok: boolean | null;
  source?: string;
  pv?: PValue | null;
  /** a value you entered or a rule, not a computed figure */
  input?: boolean;
}
export interface ProofGroup { title: string; subtitle?: string; nodeId?: string; lines: ProofLine[] }
export interface Proof { groups: ProofGroup[]; checked: number; matched: number; documented: number }

const UNIT: Record<string, string> = { rps: "req/s", ms: "ms", percent: "%", usd_per_month: "/mo", usd: "", count: "" };

export function num(v: number, max = 4): string {
  return numberFormat(max).format(v);
}
function fmtValue(pv: PValue | null | undefined): string {
  if (!pv || pv.value === null) return pv?.state ? pv.state.toLowerCase().replace(/_/g, " ") : "–";
  const v = pv.value;
  if (pv.unit === "usd_per_month") return `$${numberFormat(2, 2).format(v)}/mo`;
  if (pv.unit === "usd") return `$${numberFormat(2, 2).format(v)}`;
  const u = UNIT[pv.unit] ?? pv.unit;
  return u === "%" ? `${num(v, 2)}%` : `${num(v, 2)}${u ? ` ${u}` : ""}`;
}
const money = (v: number) => `$${numberFormat(4, 2).format(v)}`;

/** Agreement with the engine's figure, allowing for its rounding to two decimals. */
function close(a: number, b: number, tol = 0.0051): boolean {
  return Math.abs(a - b) <= Math.max(tol, Math.abs(b) * 1e-6);
}

// ---------------------------------------------------------------- a tiny arithmetic evaluator (+ − × ÷ and brackets)
function evaluate(src: string): number | null {
  const s = src.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/,/g, "");
  if (!/^[\d.\s+\-*/()]+$/.test(s)) return null;
  let i = 0;
  const peek = () => { while (s[i] === " ") i++; return s[i]; };
  const number = (): number | null => {
    const m = /^\d+(\.\d+)?/.exec(s.slice(i));
    if (!m) return null;
    i += m[0].length;
    return Number(m[0]);
  };
  const factor = (): number | null => {
    const c = peek();
    if (c === "-") { i++; const f = factor(); return f === null ? null : -f; }
    if (c === "(") { i++; const v = expr(); if (peek() !== ")") return null; i++; return v; }
    return number();
  };
  const term = (): number | null => {
    let v = factor();
    while (v !== null && (peek() === "*" || peek() === "/")) {
      const op = s[i++]; const r = factor();
      if (r === null) return null;
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const expr = (): number | null => {
    let v = term();
    while (v !== null && (peek() === "+" || peek() === "-")) {
      const op = s[i++]; const r = term();
      if (r === null) return null;
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  const v = expr();
  return v !== null && peek() === undefined && Number.isFinite(v) ? v : null;
}

/** Put the inputs' numbers into the formula's names; null when a name is left over. */
function substitute(formula: string, inputs: Record<string, number> | undefined): string | null {
  if (!inputs) return null;
  const out = formula.replace(/[A-Za-z_][A-Za-z0-9_.]*/g, (w) => (w in inputs && Number.isFinite(inputs[w]) ? num(inputs[w], 6) : `§${w}§`));
  return out.includes("§") ? null : out;
}

function lineFromFormula(label: string, pv: PValue | null | undefined): ProofLine {
  if (!pv) return { label, expr: "–", value: "–", ok: null };
  const inputs = pv.inputs as Record<string, number> | undefined;
  // flat latency: the base value until the limit
  if (/^B \(/.test(pv.formula) && inputs && typeof inputs.B === "number" && pv.value !== null) {
    return { label, expr: `base latency from the price chart, flat below the limit = ${num(inputs.B, 4)}`, value: fmtValue(pv), ok: close(inputs.B, pv.value), source: pv.source, pv };
  }
  // banded request price: the first 300 million at one price, the rest at the band price (per million)
  if (/^banded/.test(pv.formula) && inputs && typeof inputs.requests === "number" && typeof inputs.price === "number" && typeof inputs.bandPrice === "number" && pv.value !== null) {
    const m = inputs.requests / 1e6, first = Math.min(m, 300), rest = Math.max(0, m - 300);
    const calc = first * inputs.price + rest * inputs.bandPrice;
    return { label, expr: `${num(first, 4)} million × $${num(inputs.price, 4)} + ${num(rest, 4)} million × $${num(inputs.bandPrice, 4)} (banded)`, value: fmtValue(pv), ok: close(Math.round(calc * 100) / 100, pv.value) || close(calc, pv.value), source: pv.source, pv };
  }
  if (pv.value === null && /≥ 100%/.test(pv.formula)) {
    return { label, expr: "overloaded: utilisation is at or over 100%, so the queue never settles and latency has no finite value", value: fmtValue(pv), ok: null, source: pv.source, pv };
  }
  const sub = substitute(pv.formula, inputs);
  const calc = sub ? evaluate(sub) : null;
  if (sub && calc !== null && pv.value !== null) {
    return { label, expr: `${pv.formula} = ${sub}`, value: fmtValue(pv), ok: close(calc, pv.value), source: pv.source, pv };
  }
  const ins = inputs ? Object.entries(inputs).map(([k, v]) => `${k} = ${num(v, 6)}`).join(", ") : "";
  return { label, expr: `${pv.formula}${ins ? ` (${ins})` : ""}`, value: fmtValue(pv), ok: null, source: pv.source, pv };
}

function sumLine(label: string, parts: { name: string; v: number }[], pv: PValue | null | undefined, unitFmt: (v: number) => string): ProofLine {
  const total = parts.reduce((s, p) => s + p.v, 0);
  const expr = parts.length ? parts.map((p) => `${unitFmt(p.v)} (${p.name})`).join(" + ") : "nothing";
  // each part is stored at two decimals, so a sum of n parts can be up to n half-cents away from the engine's total
  const tol = 0.0051 + parts.length * 0.005;
  return { label, expr, value: fmtValue(pv), ok: pv && pv.value !== null ? close(total, pv.value, tol) : null, source: pv?.source, pv };
}

export function buildProof(arch: Architecture, r: EngineResult, conf?: ConfidenceResult | null): Proof {
  const groups: ProofGroup[] = [];
  const label = (id: string) => r.nodes.find((n) => n.nodeId === id)?.label ?? id;
  const w = arch.workload;
  const k = w.peakMultiplier ?? 1;

  // inputs
  const peak = w.rps * k;
  groups.push({
    title: "Workload",
    subtitle: "What you entered, and the two rules from the price chart",
    lines: [
      { label: "Peak rate", expr: `normal rate × peak multiplier = ${num(w.rps)} × ${num(k)}`, value: `${num(peak, 2)} req/s`, ok: null, input: true },
      { label: "Read share", expr: "as entered", value: `${num(w.readRatio * 100, 2)}%`, ok: null, input: true },
      { label: "A month", expr: "price chart rule", value: "730 hours", ok: null, input: true },
      { label: "Requests a month", expr: `req/s × 2,628,000 (price chart rule) = ${num(w.rps)} × 2,628,000`, value: `${num(w.rps * 2_628_000, 0)} requests`, ok: null, input: true },
    ],
  });

  // per component
  for (const n of r.nodes) {
    const lines: ProofLine[] = [];
    const inc = r.edges.filter((e) => e.to === n.nodeId && e.live && !e.backEdge);
    if (inc.length) lines.push(sumLine("Load at peak", inc.map((e) => ({ name: `from ${label(e.from)}`, v: e.rps.value ?? 0 })), n.totalRps, (v) => num(v, 2)));
    else lines.push({ label: "Load at peak", expr: n.totalRps.value !== null && close(peak, n.totalRps.value) ? `entry point: the peak rate, ${num(peak, 2)}` : `entry point: ${n.totalRps.formula}`, value: fmtValue(n.totalRps), ok: n.totalRps.value !== null ? (close(peak, n.totalRps.value) ? true : null) : null, source: n.totalRps.source, pv: n.totalRps });
    if (n.capacity) lines.push(lineFromFormula("Capacity", n.capacity));
    if (n.utilisation && n.utilisation.value !== null) {
      const syn = n.utilisationSync?.value, buf = n.utilisationBuffered?.value;
      if (buf && syn !== null && syn !== undefined) {
        lines.push({ label: "Utilisation", expr: `direct + queued = ${num(syn, 2)}% + ${num(buf, 2)}%`, value: fmtValue(n.utilisation), ok: close(syn + buf, n.utilisation.value), source: n.utilisation.source, pv: n.utilisation });
      } else if (n.capacity?.value && n.totalRps.value !== null) {
        const L = n.totalRps.value, C = n.capacity.value;
        const u = (L / C) * 100;
        // load and capacity are both stored at two decimals: carry that rounding through the division
        const tol = 0.0051 + 100 * (0.005 / C + (L * 0.005) / (C * C));
        // a design where plain load ÷ capacity is not the rule (read replicas, the write floor) is re-checked from the
        // engine's own formula and inputs instead
        if (close(u, n.utilisation.value, tol)) lines.push({ label: "Utilisation", expr: `load ÷ capacity × 100 = ${num(L, 2)} ÷ ${num(C, 2)} × 100`, value: fmtValue(n.utilisation), ok: true, source: n.utilisation.source, pv: n.utilisation });
        else lines.push(lineFromFormula("Utilisation", n.utilisation));
      } else lines.push(lineFromFormula("Utilisation", n.utilisation));
    }
    if (n.onRequestPath) lines.push(lineFromFormula("Latency", n.latency));
    const cls = r.costLines.filter((l) => l.nodeId === n.nodeId);
    for (const l of cls) {
      const calc = l.quantity * l.unitPrice;
      const flat = l.cost.value !== null && (close(Math.round(calc * 100) / 100, l.cost.value) || close(calc, l.cost.value));
      if (!flat) { lines.push(lineFromFormula(`Cost: ${l.description.replace(/^.*?:\s*/, "")}`, l.cost)); continue; }
      lines.push({
        label: `Cost: ${l.description.replace(/^.*?:\s*/, "")}`,
        expr: `${num(l.quantity, 4)} ${l.unit} × ${money(l.unitPrice)} (row ${l.priceId})`,
        value: fmtValue(l.cost),
        ok: true,
        source: l.cost.source,
        pv: l.cost,
      });
    }
    if (cls.length > 1) lines.push(sumLine("Component cost", cls.map((l) => ({ name: l.priceId, v: l.cost.value ?? 0 })), n.monthlyCost, money));
    groups.push({ title: n.label, subtitle: `${n.nodeId} · ${n.type.replace(/_/g, " ")}`, nodeId: n.nodeId, lines });
  }

  // other cost lines (no component)
  const other = r.costLines.filter((l) => !l.nodeId);
  if (other.length) {
    groups.push({
      title: "Other costs",
      lines: other.map((l): ProofLine => {
        const calc = l.quantity * l.unitPrice;
        const flat = l.cost.value !== null && (close(Math.round(calc * 100) / 100, l.cost.value) || close(calc, l.cost.value));
        // not a flat quantity × price (banded or tiered): re-check it from its own formula instead
        if (!flat) return lineFromFormula(l.description, l.cost);
        return { label: l.description, expr: `${num(l.quantity, 4)} ${l.unit} × ${money(l.unitPrice)} (row ${l.priceId})`, value: fmtValue(l.cost), ok: true, source: l.cost.source, pv: l.cost };
      }),
    });
  }

  // totals
  const totalInputs = Object.entries((r.monthlyCost.inputs ?? {}) as Record<string, number>).map(([kk, v]) => ({ name: r.nodes.some((n) => n.nodeId === kk) ? label(kk) : kk, v }));
  // costs of the design as a whole are in the total too
  if (r.transfer) totalInputs.push({ name: "data sent out", v: r.transfer.cost.value ?? 0 });
  if (r.crossZone) totalInputs.push({ name: "between zones", v: r.crossZone.cost.value ?? 0 });
  for (const l of r.costLines) if (l.id.startsWith("lineitem.")) totalInputs.push({ name: l.description, v: l.cost.value ?? 0 });
  const pathInputs = Object.entries((r.latency.mean.inputs ?? {}) as Record<string, number>).map(([kk, v]) => ({ name: label(kk.replace(/^node\./, "").replace(/\.latency$/, "")), v }));
  groups.push({
    title: "Totals",
    lines: [
      sumLine("Monthly cost", totalInputs, r.monthlyCost, money),
      ...(pathInputs.length ? [sumLine("Worst-path latency", pathInputs, r.latency.mean, (v) => `${num(v, 2)} ms`)] : []),
    ],
  });

  // how sure: from many engine runs, so shown with its method but not counted as a re-checked figure
  if (conf) {
    const how = `${conf.trials} runs, each capacity × [${1 - conf.spread}, ${1 + conf.spread}], cache hit ratio ± ${conf.hitSpread}, seeded from the run hash`;
    const lines: ProofLine[] = [
      { label: conf.verdict === "FEASIBLE" ? "Holds in" : "Passes in", expr: `share of ${how} that pass every check`, value: `${num(conf.passPct, 1)}%`, ok: null, input: true },
    ];
    if (conf.atRisk) lines.push({ label: "At risk", expr: `${conf.atRisk.label} at or above the 75% line, where measured latency rises sharply`, value: `${num(conf.atRisk.utilisationPct, 2)}%`, ok: null, input: true });
    for (const b of conf.breakers) lines.push({ label: `Breaks it: ${b.label}`, expr: "share of failing runs where this part is the limit", value: `${num(b.sharePct, 1)}%`, ok: null, input: true });
    if (conf.repairCost) lines.push({ label: "Cost to keep passing", expr: `Sizer repair on ${conf.repairCost.trials} failing runs: median, 90th percentile`, value: `$${num(conf.repairCost.p50, 2)} – $${num(conf.repairCost.p90, 2)}/mo`, ok: null, input: true });
    groups.push({ title: "How sure", subtitle: "the verdict on plausible variations of the assumptions", lines });
  }

  let checked = 0, matched = 0, documented = 0;
  for (const g of groups) for (const l of g.lines) {
    if (l.input) continue;
    if (l.ok === null) documented++;
    else { checked++; if (l.ok) matched++; }
  }
  return { groups, checked, matched, documented };
}

/** The worksheet as Markdown, for download. */
export function proofMarkdown(arch: Architecture, r: EngineResult, p: Proof): string {
  const out = [`# SystemCraft worksheet: ${arch.name ?? arch.id}`, "", `Run ${r.runId} · ${r.profile} profile · ${r.priceBookVersion} · ${r.engineVersion}`, "", `Verdict: ${r.verdict}. ${p.matched} of ${p.checked} figures re-checked with plain arithmetic match the engine; ${p.documented} more are shown with their formula and inputs.`, ""];
  for (const g of p.groups) {
    out.push(`## ${g.title}${g.subtitle ? ` (${g.subtitle})` : ""}`, "", "| Figure | Working | Engine | Check |", "|---|---|---|---|");
    for (const l of g.lines) out.push(`| ${l.label} | ${l.expr.replace(/\|/g, "/")} | ${l.value} | ${l.ok === null ? "documented" : l.ok ? "matches" : "DIFFERS"} |`);
    out.push("");
  }
  return out.join("\n");
}
