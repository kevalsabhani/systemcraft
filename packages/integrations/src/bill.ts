// The engine's monthly cost beside a real AWS bill, by service. The bill is the output of
//   aws ce get-cost-and-usage --time-period Start=…,End=… --granularity MONTHLY --metrics UnblendedCost --group-by Type=DIMENSION,Key=SERVICE
import type { Architecture } from "@systemcraft/shared";
import { BILLED_AS } from "@systemcraft/knowledge";
import { addCosts, costByGroup, runEngine } from "@systemcraft/engine";
import { ImportError } from "./draft";

export interface BillLine { service: string; predicted: number; actual: number; errorPct: number | null }
export interface BillComparison { lines: BillLine[]; /** the services that are in both */ total: BillLine; /** billed, but not in the design */ notInDesign: { service: string; actual: number }[]; /** predicted, with no line of its own on the bill */ shared: number; days: number }

export function compareBill(a: Architecture, input: string): BillComparison {
  let j: { ResultsByTime?: { TimePeriod: { Start: string; End: string }; Groups?: { Keys: string[]; Metrics: Record<string, { Amount: string }> }[] }[] };
  try { j = JSON.parse(input); } catch { throw new ImportError("This is not valid JSON."); }
  if (!Array.isArray(j.ResultsByTime) || !j.ResultsByTime.some((r) => r.Groups?.length)) throw new ImportError("This is not the output of aws ce get-cost-and-usage grouped by SERVICE.");
  const billed = new Map<string, number>();
  let days = 0;
  for (const r of j.ResultsByTime) {
    days += (Date.parse(r.TimePeriod.End) - Date.parse(r.TimePeriod.Start)) / 86_400_000;
    for (const g of r.Groups ?? []) billed.set(g.Keys[0], (billed.get(g.Keys[0]) ?? 0) + Number(Object.values(g.Metrics)[0].Amount));
  }
  if (!(days > 0)) throw new ImportError("The bill covers no days.");
  const month = 730 / 24 / days; // the engine's month is 730 hours
  const r = runEngine(a, { skipReliability: true });
  if (r.monthlyCost.value === null) throw new ImportError(`The design has no cost: ${r.issues.find((i) => i.severity === "error")?.message ?? r.verdict}`);
  const { groups: predicted, rest } = costByGroup(r, (type) => BILLED_AS[type] ?? null);
  const line = (service: string, p: number, actual: number): BillLine => ({ service, predicted: p, actual, errorPct: actual > 0 ? ((p - actual) / actual) * 100 : null });
  const lines = [...predicted].map(([s, p]) => line(s, p, (billed.get(s) ?? 0) * month));
  const both = lines.filter((l) => l.actual > 0);
  return {
    lines, total: line("Services in both", addCosts(both.map((l) => l.predicted)), both.reduce((s, l) => s + l.actual, 0)),
    notInDesign: [...billed].filter(([s, v]) => !predicted.has(s) && v > 0).map(([service, v]) => ({ service, actual: v * month })).sort((x, y) => y.actual - x.actual),
    shared: rest, days,
  };
}
