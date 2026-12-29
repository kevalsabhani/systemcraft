// The confidence estimate: deterministic (seeded from the run hash), pure (no Math.random, input untouched), and
// telling on the samples: W1 passes but runs a part at 80%, the flash sale never passes as entered.
import { describe, it, expect, vi, afterEach } from "vitest";
import { confidence, confidenceFigures, AT_RISK_UTILISATION, SAMPLES, sampleSaas, sampleW1, runEngine } from "../src";

afterEach(() => vi.restoreAllMocks());

describe("confidence", () => {
  it("is deterministic and does not use Math.random", () => {
    const spy = vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("Math.random used"); });
    const a = confidence(sampleW1());
    const b = confidence(sampleW1());
    expect(a).toEqual(b);
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not change the design it is given", () => {
    const w = sampleW1();
    const before = JSON.stringify(w);
    confidence(w);
    expect(JSON.stringify(w)).toBe(before);
  });

  it("W1: passes, but its busiest part runs in the at-risk range, and the verdict does not always hold", () => {
    const c = confidence(sampleW1())!;
    expect(c.verdict).toBe("FEASIBLE");
    expect(c.atRisk?.utilisationPct).toBeGreaterThanOrEqual(AT_RISK_UTILISATION);
    expect(c.passPct).toBeGreaterThan(50);
    expect(c.passPct).toBeLessThan(95);
    expect(c.breakers.map((x) => x.nodeId)).toContain("db1");
    expect(c.repairCost!.p50).toBeGreaterThan(runEngine(sampleW1()).monthlyCost.value!);
    expect(c.repairCost!.p90).toBeGreaterThanOrEqual(c.repairCost!.p50);
  });

  it("a design with plenty of room is not at risk and holds every time", () => {
    const w = sampleW1();
    w.workload.rps = 200;
    const c = confidence(w)!;
    expect(c.verdict).toBe("FEASIBLE");
    expect(c.atRisk).toBeNull();
    expect(c.passPct).toBe(100);
    expect(c.repairCost).toBeNull();
  });

  it("the flash sale as entered never passes", () => {
    const c = confidence(SAMPLES.find((s) => s.id === "flash-sale")!.build())!;
    expect(c.verdict).toBe("INFEASIBLE");
    expect(c.passPct).toBe(0);
    expect(c.agreementPct).toBe(100);
  });

  it("returns nothing for an empty or invalid design", () => {
    const w = sampleW1();
    expect(confidence({ ...w, nodes: [], edges: [] })).toBeNull();
    expect(confidence({ ...w, workload: { ...w.workload, rps: -5 } })).toBeNull();
  });

  it("gives figures the AI can cite", () => {
    const c = confidence(sampleW1())!;
    const f = confidenceFigures(c, "run_x");
    expect(f["confidence.pass_pct"].value).toBe(c.passPct);
    expect(f["confidence.at_risk_util"].nodeId).toBe(c.atRisk!.nodeId);
    expect(f["confidence.repair_cost.p90"].unit).toBe("usd_per_month");
  });
  it("barely moves with the seed, so a new version does not change what a design is told", () => {
    const b = runEngine(sampleSaas());
    const shares = Array.from({ length: 8 }, (_, i) => confidence(sampleSaas(), { repairTrials: 0 }, { ...b, runHash: `seed-${i}` })!.passPct);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(3); // independent draws: up to 14 points
  });
});
