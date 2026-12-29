// Check and diagnostic messages name parts by label (with the id) and print money formatted (not as in:
// "orders works at 120%", "10932.36 … 9000").
import { describe, it, expect } from "vitest";
import { runEngine, sampleW1 } from "../src";

describe("readable check messages", () => {
  it("names the overloaded part by its label and formats the budget", () => {
    const a = sampleW1();
    a.workload.rps = 1300;
    a.constraints.budgetMonthlyUSD = 300;
    const r = runEngine(a);
    const cap = r.checks.find((c) => c.id === "capacity")!;
    expect(cap.passed).toBe(false);
    expect(cap.message).toMatch(/^Booking API \(api1\) works at 104% of its capacity/);
    const budget = r.checks.find((c) => c.id === "budget")!;
    expect(budget.message).toBe("The total cost $322.15 is above the $300.00 budget, by $22.15.");
  });

  it("names nodes by label in setting warnings", () => {
    const a = sampleW1();
    delete a.nodes.find((n) => n.id === "cache1")!.config.cacheHitRatio;
    const r = runEngine(a);
    expect(r.issues.find((i) => i.code === "MISSING_SETTING_DEFAULTED")!.message).toMatch(/^Package catalogue cache \(cache1\): no hit ratio set/);
  });
});
