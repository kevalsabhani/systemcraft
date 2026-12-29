// The check that runs in a build: does a design still meet its limits, and what did this change do to its cost and
// latency? Written as Markdown, so that it can be posted on a merge request.
import type { Architecture, EngineResult, Profile } from "@systemcraft/shared";
import { clone, runEngine } from "@systemcraft/engine";
import { costBasis, costBasisText, newerFormat } from "@systemcraft/knowledge";
import { ImportError } from "./draft";

export interface CheckOptions {
  budget?: number; maxLatencyMs?: number; profile?: Profile;
  /** the design before the change */
  baseline?: Architecture;
  /** fail when the cost rises by more than this, in percent of the baseline */
  maxCostIncreasePct?: number;
}
export interface CheckReport { ok: boolean; failures: string[]; warnings: string[]; result: EngineResult; markdown: string }

const usd = (v: number | null) => (v === null ? "none" : `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const ms = (v: number | null) => (v === null ? "none" : `${v.toFixed(1)} ms`);
export const cell = (s: string) => s.replace(/[|\r\n<>]/g, " ");

/** A design file as the app downloads it. */
export function parseDesign(input: string): Architecture {
  let a: Architecture;
  try { a = JSON.parse(input); } catch { throw new ImportError("The design is not valid JSON. Download it from SystemCraft with File, Download as JSON."); }
  if (!a || !Array.isArray(a.nodes) || !Array.isArray(a.edges) || !a.workload || !a.constraints) throw new ImportError("This JSON is not a SystemCraft design.");
  const newer = newerFormat(a);
  if (newer) throw new ImportError(newer);
  return a;
}

export function checkDesign(design: Architecture, o: CheckOptions = {}): CheckReport {
  const set = (a: Architecture): Architecture => {
    const c = clone(a);
    if (o.profile) c.profile = o.profile;
    if (o.budget !== undefined) c.constraints.budgetMonthlyUSD = o.budget;
    if (o.maxLatencyMs !== undefined) c.constraints.maxLatencyMs = o.maxLatencyMs;
    return c;
  };
  const r = runEngine(set(design));
  const failures = !design.nodes.length ? ["The design has no components."] : r.verdict === "INVALID"
    ? r.issues.filter((i) => i.severity === "error").map((i) => i.message)
    : r.checks.filter((c) => !c.passed && c.state !== "NOT_APPLICABLE").map((c) => c.message);
  if (r.verdict !== "FEASIBLE" && !failures.length) failures.push(`The design is ${r.verdict}.`);
  const warnings = r.issues.filter((i) => i.severity === "warning").map((i) => i.message);
  const was = o.baseline ? runEngine(set(o.baseline), { skipReliability: true }) : null;
  const cost = r.monthlyCost.value, latency = r.latency.mean.value;
  if (was && o.maxCostIncreasePct !== undefined && cost !== null && was.monthlyCost.value) {
    const rise = ((cost - was.monthlyCost.value) / was.monthlyCost.value) * 100;
    if (rise > o.maxCostIncreasePct) failures.push(`The cost rises by ${rise.toFixed(1)}%, more than the ${o.maxCostIncreasePct}% allowed.`);
  }
  const ok = failures.length === 0;
  const row = (name: string, now: number | null, before: number | null | undefined, limit: number | null, f: (v: number | null) => string) => {
    const change = before == null || now == null ? "" : Math.abs(now - before) < 0.005 ? "no change" : `${now > before ? "+" : "−"}${f(Math.abs(now - before))}`;
    return `| ${name} | ${was ? `${f(before ?? null)} | ` : ""}${f(now)} | ${was ? `${change} | ` : ""}${limit === null ? "none" : f(limit)} |`;
  };
  const k = set(design).constraints;
  const busiest = r.nodes.filter((n) => n.utilisation?.value != null).sort((a, b) => b.utilisation!.value! - a.utilisation!.value!).slice(0, 3);
  const md = [
    `### SystemCraft: ${ok ? "passes" : "fails"}: ${cell(design.name ?? design.id)}`, "",
    ...(failures.length ? [...failures.map((f) => `- ❌ ${cell(f)}`), ""] : []),
    was ? "| | Before | Now | Change | Limit |" : "| | Now | Limit |", was ? "|---|---|---|---|---|" : "|---|---|---|",
    row("Monthly cost", cost, was?.monthlyCost.value, k.budgetMonthlyUSD, usd), row("Worst-path latency", latency, was?.latency.mean.value, k.maxLatencyMs, ms), "",
    ...(busiest.length ? [`Busiest at peak: ${busiest.map((n) => `${cell(n.label)} ${n.utilisation!.value!.toFixed(0)}%`).join(", ")}.`, ""] : []),
    ...(warnings.length ? ["<details><summary>Warnings</summary>", "", ...warnings.map((w) => `- ${cell(w)}`), "", "</details>", ""] : []),
    `${costBasisText(costBasis(r.profile, design.workload.includeTransferOut), new Date().toISOString().slice(0, 10))}`, "",
    `Profile ${r.profile}, engine ${r.engineVersion}, prices ${r.modelVersion}, run \`${r.runId}\`.`,
  ].join("\n");
  return { ok, failures, warnings, result: r, markdown: md };
}
