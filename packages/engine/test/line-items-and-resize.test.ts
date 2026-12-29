// Malformed line items, a one-cent rounding tie, silent missing capacity, and a fix
// card that called budget and latency failures unfixable.
import { describe, it, expect } from "vitest";
import { cheapestResize, surgeScenario, checkStated, parseRequirement, runArchitect, runEngine, sampleW1, size, unreadQuantities } from "../src";
import type { Architecture } from "@systemcraft/shared";

const withItems = (lineItems: unknown): Architecture => ({ ...sampleW1(), lineItems } as Architecture);

describe("cost-only line items", () => {
  it.each([[[null]], [[{ priceId: "secret" }]], [[{ priceId: "secret", quantity: null }]], [[{ priceId: "secret", quantity: "3" }]], [[{ priceId: "secret", quantity: -5000 }]], [[{ quantity: 1 }]], ["x"], [{ a: 1 }]])("refuses %j without throwing", (items) => {
    for (const run of [() => runEngine(withItems(items)), () => size(withItems(items), { mode: "optimise" }).result]) expect(run).not.toThrow();
    const r = runEngine(withItems(items));
    expect(r.verdict).toBe("INVALID");
    expect(r.issues.some((i) => i.severity === "error" && /ine ?[iI]tem/.test(i.message))).toBe(true);
  });
  it("leaves a missing or empty list alone", () => {
    for (const items of [undefined, null, []]) expect(runEngine(withItems(items)).monthlyCost.value).toBe(322.15);
  });
});

it("a request bill that lands on half a cent rounds up, whatever the binary noise", () => {
  const a: Architecture = { ...sampleW1(), nodes: [{ id: "gw", type: "api_gateway", tier: { instanceSize: "apigw.tier1", replicas: 1 }, config: {} }], edges: [] } as Architecture;
  a.workload = { ...a.workload, rps: 195, peakMultiplier: 1.5, peakDurationMin: 180, peaksPerMonth: 30 } as Architecture["workload"];
  a.constraints = { budgetMonthlyUSD: null, maxLatencyMs: null };
  const r = runEngine(a);
  const band2 = r.costLines!.find((l) => l.unitPrice === 0.9)!;
  expect(band2.cost.value).toBe(219.65); // 244.05 million × $0.90 = $219.645, half-up
});

it("a part with no capacity set says it has no limit", () => {
  const a = sampleW1();
  a.nodes.push({ id: "vm", type: "virtual_machine", tier: { instanceSize: "vm.t4g.micro", replicas: 1 }, config: {} } as never);
  a.edges.push({ from: a.nodes[0].id, to: "vm", mode: "sync", traffic: "both", ratio: 1 } as never);
  const r = runEngine(a);
  if (r.issues.some((i) => i.code === "UNKNOWN_TYPE" || i.code === "UNKNOWN_TIER")) throw new Error(JSON.stringify(r.issues));
  expect(r.issues.map((i) => i.code)).toContain("NO_CAPACITY_SET");
});

describe("cheapestResize", () => {
  const oversized = () => { const a = sampleW1(); a.nodes.find((n) => n.id === "api1")!.tier.replicas = 12; a.constraints.budgetMonthlyUSD = 350; return a; };
  it("fixes a budget failure, where no part is overloaded", () => {
    const a = oversized();
    expect(runEngine(a).checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(["budget"]);
    const { fix } = cheapestResize(a);
    expect(fix!.result!.verdict).toBe("FEASIBLE");
    expect(fix!.result!.monthlyCost.value!).toBeLessThanOrEqual(350);
  });
  it("fixes a latency failure", () => {
    const a = sampleW1(); a.constraints.maxLatencyMs = 110;
    expect(runEngine(a).checks.filter((c) => !c.passed).map((c) => c.id)).toEqual(["latency"]);
    expect(cheapestResize(a).fix?.result?.verdict).toBe("FEASIBLE");
  });
  it("calls it impossible only with a proof", () => {
    const a = sampleW1(); a.constraints.budgetMonthlyUSD = 1;
    expect(cheapestResize(a)).toEqual({ fix: null, proven: true });
  });
});

describe("the requirement reader", () => {
  const read = (t: string) => { const { stated, diagnostics } = checkStated(t, parseRequirement(t)); return { v: Object.fromEntries(stated.map((s) => [s.field, s.value])), diagnostics, unread: unreadQuantities(t, stated).map((d) => d.message) }; };
  it.each([
    ["200 rps, $3,000 monthly", { rps: 200, budget: 3000 }],
    ["max $900 monthly at 300 rps", { rps: 300, budget: 900 }],
    ["USD 800, 40% writes, 100 rps", { budget: 800, readPct: 60, rps: 100 }],
    ["50 million requests a day", { rps: 579 }],
    ["100 rps, results within 30 minutes, under 2 seconds", { rps: 100, completionWindowMin: 30, maxLatencyMs: 2000 }],
    ["$3k per month, 2.5k rps", { budget: 3000, rps: 2500 }],
  ])("reads %s", (t, want) => { const r = read(t); expect(r.v).toEqual(want); expect(r.unread).toEqual([]); });
  it("does not call a quantity unused when two quotes share a word", () => expect(read("900 rps, 6x spikes lasting 30 minutes")).toMatchObject({ v: { rps: 900, peakMultiplier: 6, peakDurationMin: 30 }, unread: [] }));
  it("names every quantity it did not use", () => expect(read("300 rps in 3 regions").unread.join()).toContain('"3 regions" was not used'));
});

it("the Architect puts no queue ahead of a store that must stay strongly consistent", async () => {
  const a = sampleW1(); a.workload.peakMultiplier = 10; a.constraints.maxLatencyMs = 200;
  const r = await runArchitect(a, { constraints: [{ kind: "require_strong_consistency", node: "db1" }] as never });
  expect(r.changes.join()).not.toMatch(/queue|broker/i);
  expect(r.best!.nodes.map((n) => n.type)).not.toContain("message_queue");
  expect((await runArchitect(a)).changes.join()).toContain("queue");
});

it("warns that several calls per request are counted once in worst-path latency", () => {
  const codes = (ratio: number) => { const a = sampleW1(); a.edges.find((e) => e.to === "api1")!.ratio = ratio; a.workload.rps = 100; return runEngine(a).issues.map((i) => i.code); };
  expect(codes(3)).toContain("REPEATED_CALLS_IN_PARALLEL");
  expect(codes(1)).not.toContain("REPEATED_CALLS_IN_PARALLEL");
});

describe("a surge is sized for every limit", () => {
  // found by sweeping: sized for the load alone, W1 at 3× takes 287.32 ms
  const at = (ms: number) => { const a = sampleW1(); a.constraints.maxLatencyMs = ms; return surgeScenario(a, 3); };
  it("meets the latency limit when a size that does exists", () => {
    const r = at(200);
    expect(r.scaled.result.latency.mean.value!).toBeLessThanOrEqual(200);
    expect([r.survives, r.passes, r.scaled.result.verdict]).toEqual([true, true, "FEASIBLE"]);
  });
  it("carries the load but does not claim to pass when none exists", () => {
    const r = at(20);
    expect([r.survives, r.passes, r.scaled.result.verdict]).toEqual([true, false, "INFEASIBLE"]);
  });
  it("leaves the scored answer alone", () => expect(surgeScenario(sampleW1(), 3).scaled.result.monthlyCost.value).toBe(400.01));
});
