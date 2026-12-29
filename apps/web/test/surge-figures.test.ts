import { describe, expect, it } from "vitest";
import { runEngine, sampleW1, surge } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import { billedLess, costAgainst, humanTiers } from "../src/format";

const at = (a: Architecture, k: number) => runEngine({ ...a, workload: { ...a.workload, peakMultiplier: k } });
describe("figures for growing traffic", () => {
  const a = { ...sampleW1(), nodes: sampleW1().nodes.map((x) => (x.type === "compute" ? { ...x, tier: { ...x.tier, replicas: 4 } } : x)) } as Architecture, today = runEngine(a);
  it("on the stress slider, the cost of today's sizes never falls as traffic rises", () => {
    const shown = [1, 1.5, 2, 3, 4, 5, 7, 10].map((k) => { const r = at(a, k); return (billedLess(today, r) ? r.costAlways : r.monthlyCost).value!; });
    expect(shown).toEqual([...shown].sort((x, y) => x - y));
    expect(shown[0]).toBe(today.monthlyCost.value);
  });
  it("one difference against today, whichever screen asks", () => {
    const r = at({ ...a, nodes: a.nodes.map((x) => ({ ...x, tier: { ...x.tier, replicas: x.tier.replicas * 4 } })) }, 3), c = costAgainst(today, r);
    expect(c.value).toBeCloseTo((c.kept ? r.costAlways : r.monthlyCost).value! - today.monthlyCost.value!, 2);
    expect(surge(a, 3).workload.peakMultiplier).toBe(3);
  });
  it("says that requests wait, not that latency has no limit", () => expect(humanTiers("The worst path is overloaded, so its latency has no limit.")).toBe("The slowest route is overloaded, so the backlog keeps growing."));
});
