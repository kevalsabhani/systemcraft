// Every cost line is price × quantity (the base chart's rule) and links to the official pricing page of its row; the
// banded API-gateway price is billed as one line per band, with the total unchanged (golden F2c: $2,672.81).
import { describe, it, expect } from "vitest";
import { runEngine, sampleW1, applyMutation, costBreakdown } from "../src";

const viaGateway = () => {
  const r = applyMutation(sampleW1(), { kind: "swap_type", node: "lb1", toType: "api_gateway" });
  if (!r.ok) throw new Error(r.reason);
  return r.arch;
};

describe("cost lines", () => {
  it("bills the banded gateway price as two lines, each price × quantity, total unchanged", () => {
    const r = runEngine(viaGateway());
    expect(r.monthlyCost.value).toBe(2672.81);
    const gw = r.costLines.filter((l) => l.nodeId === "lb1");
    expect(gw.map((l) => [l.priceId, l.quantity, l.unitPrice, l.cost.value])).toEqual([
      ["apigw.tier1", 300, 1, 300],
      ["apigw.tier2", 2328, 0.9, 2095.2],
    ]);
    expect(r.figures["node.lb1.cost"].value).toBe(2395.2);
  });

  it("keeps a single line below the band", () => {
    const a = viaGateway();
    a.workload.rps = 100; // 262.8 million a month
    const gw = runEngine(a).costLines.filter((l) => l.nodeId === "lb1");
    expect(gw).toHaveLength(1);
    expect(gw[0].cost.value).toBe(262.8);
  });

  it("every cost line, line item and data-out figure links to an official AWS pricing page", () => {
    const a = sampleW1();
    a.workload.includeTransferOut = true;
    a.lineItems = [{ priceId: "secrets", quantity: 3 }];
    const r = runEngine(a);
    const urls = [...r.costLines.map((l) => l.cost.sourceUrl), r.figures["total.cost.transfer"]?.sourceUrl];
    expect(urls.every((u) => /^https:\/\/aws\.amazon\.com\/[a-z0-9/-]+\/pricing\//.test(u ?? ""))).toBe(true);
    expect(r.costLines.find((l) => l.priceId === "secrets")!.cost.sourceUrl).toBe("https://aws.amazon.com/secrets-manager/pricing/");
  });
});

describe("costBreakdown", () => {
  it("W1: the parts' costs and shares, the remainder as other costs", () => {
    const r = runEngine(sampleW1());
    const b = costBreakdown(r);
    expect(b.total).toBe(322.15);
    expect(b.rows.map((x) => x.nodeId)).toEqual(["api1", "db1", "lb1", "cache1"]);
    expect(b.rows[0]).toEqual({ nodeId: "api1", label: "Booking API", type: "compute", cost: 180.2, sharePct: 55.94 });
    expect(b.other).toEqual({ cost: 0, sharePct: 0 });
    // costs sum exactly to the total
    expect(Math.round((b.rows.reduce((s, x) => s + x.cost, 0) + b.other.cost) * 100)).toBe(32215);
  });

  it("counts data sent out and line items as other costs", () => {
    const a = sampleW1();
    a.workload.includeTransferOut = true;
    a.lineItems = [{ priceId: "secrets", quantity: 3 }];
    const r = runEngine(a);
    const b = costBreakdown(r);
    const transfer = r.figures["total.cost.transfer"].value!;
    expect(b.other.cost).toBe(Math.round((transfer + 1.2) * 100) / 100);
    expect(b.other.sharePct).toBeGreaterThan(0);
  });

  it("is empty for a design with no cost", () => {
    const r = runEngine({ ...sampleW1(), nodes: [], edges: [] });
    expect(costBreakdown(r)).toEqual({ total: 0, rows: [], other: { cost: 0, sharePct: 0 }, rest: { parts: 0, cost: 0, sharePct: 0 } });
  });
});

describe("both billing totals", () => {
  it("are the cost of the same sizing under each mode, whichever mode the workload selects", () => {
    const w = sampleW1();
    w.workload.peakMultiplier = 3;
    w.nodes.find((n) => n.id === "api1")!.tier.replicas = 15;
    const run = (peakProvisioning: "during_peak" | "always") => runEngine({ ...w, workload: { ...w.workload, peakProvisioning } });
    const a = run("during_peak"), b = run("always");
    expect(b.costDuringPeak.value).toBe(a.costDuringPeak.value);
    expect(b.costAlways.value).toBe(a.costAlways.value);
    expect(b.costDuringPeak.value!).toBeLessThan(b.costAlways.value!);
    expect(a.monthlyCost.value).toBe(a.costDuringPeak.value);
    expect(b.monthlyCost.value).toBe(b.costAlways.value);
  });
});
