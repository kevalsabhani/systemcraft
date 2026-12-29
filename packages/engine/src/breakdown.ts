// Where the money goes, from engine figures only: each part's monthly cost and share of the total, and the rest
// (data sent out, cost-only line items) as "other". The interface draws it; it does no arithmetic of its own.
import type { EngineResult } from "@systemcraft/shared";
import { Decimal, store, cmpStr } from "./util";

export interface CostBreakdown {
  /** total.cost (0 when the design has no cost or is INVALID) */
  total: number;
  /** parts with a cost above zero, most expensive first (ties by node id); sharePct is % of total, 2 decimals */
  rows: { nodeId: string; label: string; type: string; cost: number; sharePct: number }[];
  /** total − Σ part costs, exact to the cent: data sent out and line items */
  other: { cost: number; sharePct: number };
  /** with `top`: the parts beyond the first `top` rows plus `other`, as one remainder (what a short list shows last) */
  rest: { parts: number; cost: number; sharePct: number };
}

export function costBreakdown(r: EngineResult, opts: { top?: number } = {}): CostBreakdown {
  const total = r.monthlyCost.value ?? 0;
  const share = (v: number) => (total > 0 ? store((v / total) * 100) : 0);
  const rows = r.nodes
    .filter((n) => (n.monthlyCost.value ?? 0) > 0)
    .map((n) => ({ nodeId: n.nodeId, label: n.label, type: n.type, cost: n.monthlyCost.value as number, sharePct: share(n.monthlyCost.value as number) }))
    .sort((a, b) => b.cost - a.cost || cmpStr(a.nodeId, b.nodeId));
  const rest = new Decimal(total).minus(rows.reduce((s, x) => s.plus(x.cost), new Decimal(0))).toDecimalPlaces(2).toNumber();
  const other = Math.max(0, rest);
  const beyond = opts.top === undefined ? [] : rows.slice(opts.top);
  const restCost = beyond.reduce((s, x) => s.plus(x.cost), new Decimal(other)).toDecimalPlaces(2).toNumber();
  return { total, rows, other: { cost: other, sharePct: share(other) }, rest: { parts: beyond.length, cost: opts.top === undefined ? other : restCost, sharePct: share(opts.top === undefined ? other : restCost) } };
}

/** Money added up to the cent. */
export const addCosts = (list: number[]): number => list.reduce((s, x) => s.plus(x), new Decimal(0)).toDecimalPlaces(2).toNumber();

/** The monthly cost of the parts, added up by the name `of` gives each type (null: left out), and what of the total
 *  belongs to no part: data sent out, logs and line items. */
export function costByGroup(r: EngineResult, of: (type: string) => string | null): { groups: Map<string, number>; rest: number } {
  const lists = new Map<string, number[]>(), all: number[] = [];
  for (const n of r.nodes) {
    const cost = n.monthlyCost.value ?? 0, name = of(n.type);
    all.push(cost);
    if (name) lists.set(name, [...(lists.get(name) ?? []), cost]);
  }
  return { groups: new Map([...lists].map(([k, v]) => [k, addCosts(v)])), rest: new Decimal(r.monthlyCost.value ?? 0).minus(addCosts(all)).toDecimalPlaces(2).toNumber() };
}
