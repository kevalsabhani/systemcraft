// compare(resultA, resultB): every difference, ratio and direction the product shows or the LLM cites.
import type { ComparisonResult, EngineResult, FigureDiff, PValue, Health, CheckId } from "@systemcraft/shared";
import { canonicalJSON, sha256Hex, store, pv, stateFig, isOk, cmpStr } from "./util";

function scaleOf(unit: string): number {
  return unit === "requests_per_month" || unit === "count" ? 0 : 2;
}

export function diffFigure(id: string, a: PValue, b: PValue): FigureDiff {
  if (!isOk(a) || !isOk(b)) return { figure: id, a: a.value, b: b.value, unit: a.unit, delta: null, ratioPct: null, direction: "n/a" };
  const delta = store(b.value - a.value, scaleOf(a.unit));
  const ratioPct = a.value === 0 ? null : store((b.value / a.value) * 100);
  return { figure: id, a: a.value, b: b.value, unit: a.unit, delta, ratioPct, direction: delta > 0 ? "up" : delta < 0 ? "down" : "same" };
}

export function compare(a: EngineResult, b: EngineResult): ComparisonResult {
  const cmpId = "cmp_" + sha256Hex(canonicalJSON([a.runId, b.runId])).slice(0, 12);
  const diffs: FigureDiff[] = [];
  for (const id of Object.keys(a.figures).sort(cmpStr)) {
    const fb = b.figures[id];
    if (!fb) continue;
    diffs.push(diffFigure(id, a.figures[id], fb));
  }
  const d = (x: PValue, y: PValue, unit: string, what: string) => {
    const f = diffFigure(what, x, y);
    return {
      delta: f.delta === null ? stateFig("NOT_APPLICABLE", unit, "B − A", cmpId) : pv(f.delta, unit, "B − A (stored values)", { a: x.value as number, b: y.value as number }, "compare", cmpId),
      deltaPct: f.ratioPct === null ? stateFig("NOT_APPLICABLE", "percent", "(B − A) ÷ A", cmpId) : pv(store(f.ratioPct - 100), "percent", "(B ÷ A × 100) − 100", {}, "compare", cmpId),
    };
  };
  const headroom = (r: EngineResult) => {
    const u = r.figures["check.capacity.max_utilisation"];
    const t = r.figures["input.target_utilisation"];
    return isOk(u) && isOk(t) ? pv(store(t.value - u.value), "percent", "target − largest sync utilisation", {}, "compare", cmpId) : stateFig("NOT_APPLICABLE", "percent", "", cmpId);
  };
  const healthChanges: { nodeId: string; from: Health; to: Health }[] = [];
  for (const n of a.nodes) {
    const m = b.nodes.find((x) => x.nodeId === n.nodeId);
    if (m && m.health !== n.health) healthChanges.push({ nodeId: n.nodeId, from: n.health, to: m.health });
  }
  const checkChanges: { id: CheckId; from: boolean; to: boolean }[] = [];
  for (const c of a.checks) {
    const m = b.checks.find((x) => x.id === c.id);
    if (m && m.passed !== c.passed) checkChanges.push({ id: c.id, from: c.passed, to: m.passed });
  }
  const cd = d(a.monthlyCost, b.monthlyCost, "usd_per_month", "total.cost");
  const ld = d(a.latency.mean, b.latency.mean, "ms", "path.worst.latency");
  return {
    cmpId, a, b,
    cost: { a: a.monthlyCost, b: b.monthlyCost, ...cd },
    latency: { a: a.latency.mean, b: b.latency.mean, ...ld },
    peakCapacityHeadroom: { a: headroom(a), b: headroom(b) },
    healthChanges, checkChanges, verdictChanged: a.verdict !== b.verdict,
    diffs,
  };
}

/** Do these figures all lie within a share of the largest, near enough to be called the same? */
export const alike = (values: number[], share: number): boolean => Math.max(...values) - Math.min(...values) <= share * Math.max(...values);

/** Is the first cost really the lower one? Two costs within half a cent are the same bill. An unknown cost is never lower. */
export const isCheaper = (a: number | null | undefined, b: number | null | undefined): boolean => a != null && b != null && a < b - 0.005;
