// A review and a budget plan as Markdown, for the command line and for a merge request.
import type { BudgetPlan, Finding, Review } from "@systemcraft/engine";
import { costBasis, costBasisText } from "@systemcraft/knowledge";
import { cell } from "./check";

const usd = (n: number | null | undefined) => (n == null ? "—" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const change = (d: number) => (Math.abs(d) < 0.005 ? "no change" : `${d < 0 ? "−" : "+"}${usd(Math.abs(d))}`);

export function savingText(f: Finding): string {
  return f.effect ? change(f.effect.costDelta) : f.estimatedSaving ? `about −${usd(f.estimatedSaving)}` : "—";
}

export function reviewMarkdown(r: Review): string {
  const count = (l: Finding["severity"]) => r.findings.filter((f) => f.severity === l).length;
  return [
    `### SystemCraft review: ${cell(r.architecture.name ?? r.architecture.id)}`, "",
    `${usd(r.result.monthlyCost.value)} a month as it is. ${r.findings.length ? `${r.findings.length} findings: ${count("high")} high, ${count("medium")} medium, ${count("low")} low.` : "No findings."}`, "",
    ...(r.findings.length ? ["| Level | Finding | Evidence | What to do | Cost a month | Effort |", "|---|---|---|---|---|---|",
      ...r.findings.map((f) => `| ${f.severity} | ${cell(f.title)} | ${cell(f.evidence)} ([rule](${f.source.url})) | ${cell(f.action)} | ${savingText(f)} | ${f.effort} |`), ""] : []),
    ...(r.together ? [`With the ${r.together.applied.length} safe fixes together: ${usd(r.together.result.monthlyCost.value)} a month (${change(r.together.result.monthlyCost.value! - r.result.monthlyCost.value!)}). Savings overlap, so the rows do not add up to this.`, ""] : []),
    ...r.notes.map((n) => `- ${cell(n)}`), "", costBasisText(costBasis("production", r.architecture.workload.includeTransferOut), new Date().toISOString().slice(0, 10)),
  ].join("\n");
}

export function budgetMarkdown(p: BudgetPlan): string {
  const best = p.levels.find((l) => l.id === p.recommended);
  const fits = { yes: "fits", committed: "fits with a one-year commitment", no: "over budget" };
  return [
    `### What ${usd(p.budget)} a month buys`, "",
    best ? `**${best.name}**: ${best.meaning}` : "No design that carries this load fits the budget.", "",
    "| Level | Cost a month | With a one-year commitment | | Down, minutes a month |", "|---|---|---|---|---|",
    ...p.levels.map((l) => `| ${l.name} | ${usd(l.cost)} | ${usd(l.committedCost)} | ${l.cost === null ? "nothing passes" : fits[l.fits]} | ${l.downMinutes ?? "—"} |`), "",
    ...(p.capacity ? [`The budget carries up to ${p.capacity.rps.toLocaleString("en-US")} requests a second (${p.capacity.times}× today's) at the "${p.levels.find((l) => l.id === p.capacity!.level)!.name}" level.`, ""] : []),
    ...(!best && p.floorCost !== null && p.floorCost > p.budget ? [`Even with almost no traffic, the components that always run cost ${usd(p.floorCost)} a month.`, ""] : []),
    ...(p.giveUps.length ? ["What would lower the cost of the next level, each on its own:", "", "| Change | Saves | Cost then |", "|---|---|---|", ...p.giveUps.map((g) => `| ${cell(g.text)} | ${usd(g.saving)} | ${usd(g.cost)}${g.fits ? ", fits" : ""} |`), ""] : []),
    ...p.levels.filter((l) => l.problem).slice(0, 1).map((l) => `- ${cell(l.problem!)}`), ...p.notes.map((n) => `- ${cell(n)}`), "", costBasisText(costBasis("production"), new Date().toISOString().slice(0, 10)),
  ].join("\n");
}
