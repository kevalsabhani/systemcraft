// Sensitivity analysis on the verdict: how far can each bounded node's capacity assumption
// move before the verdict flips? Feasibility is monotone in capacity, so bisection is exact to tolerance.
import type { Architecture } from "@systemcraft/shared";
import { runEngine } from "./engine";
import { clone } from "./scenarios";
import { r6, fmtNum } from "./util";


export interface SensitivityRow {
  nodeId: string;
  assumedCapacity: number;
  /** capacity scale at which the verdict flips (null = no flip in [0.1, 3]) */
  flipScale: number | null;
  flipCapacity: number | null;
  plus30: string;
  minus30: string;
  statement: string;
}

export function sensitivity(arch: Architecture): SensitivityRow[] {
  const baseRes = runEngine(arch, { skipReliability: true, skipDigest: true });
  if (baseRes.verdict === "INVALID") return [];
  const feasibleAt = (id: string, s: number) => {
    const a = clone(arch);
    const n = a.nodes.find((x) => x.id === id)!;
    n.config.capacityScale = r6((n.config.capacityScale ?? 1) * s);
    return runEngine(a, { skipReliability: true, skipDigest: true }).verdict;
  };
  const rows: SensitivityRow[] = [];
  for (const nr of baseRes.nodes) {
    if (!nr.capacity || !nr.utilisation || nr.capacity.value === null) continue;
    const base = baseRes.verdict;
    const plus = feasibleAt(nr.nodeId, 1.3), minus = feasibleAt(nr.nodeId, 0.7);
    let flip: number | null = null;
    if (base === "FEASIBLE") {
      let lo = 0.1, hi = 1;
      if (feasibleAt(nr.nodeId, lo) === "FEASIBLE") flip = null;
      else { for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (feasibleAt(nr.nodeId, mid) === "FEASIBLE") hi = mid; else lo = mid; } flip = r6(hi); }
    } else {
      let lo = 1, hi = 3;
      if (feasibleAt(nr.nodeId, hi) !== "FEASIBLE") flip = null;
      else { for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (feasibleAt(nr.nodeId, mid) === "FEASIBLE") hi = mid; else lo = mid; } flip = r6(hi); }
    }
    const cap = nr.capacity.value;
    const flipCap = flip === null ? null : r6(cap * flip);
    rows.push({
      nodeId: nr.nodeId, assumedCapacity: cap, flipScale: flip, flipCapacity: flipCap, plus30: plus, minus30: minus,
      statement: flip === null
        ? `${base} holds for ${nr.nodeId} anywhere in its tested capacity range.`
        : base === "FEASIBLE"
          ? `FEASIBLE, but flips to INFEASIBLE if ${nr.nodeId} sustains less than ${fmtNum(flipCap!, 1)} rps (you assumed ${fmtNum(cap, 1)}).`
          : `INFEASIBLE, becomes FEASIBLE if ${nr.nodeId} sustains at least ${fmtNum(flipCap!, 1)} rps (you assumed ${fmtNum(cap, 1)}).`,
    });
  }
  return rows;
}
