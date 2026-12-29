import { describe, expect, it } from "vitest";
import { AWS_REGIONS, AZURE, priceFor, REGISTRY } from "@systemcraft/knowledge";
import HOME from "../../knowledge/src/aws-regions.json";
import { compareAzure, compareRegions, runEngine, sampleW1, SAMPLES } from "../src/index";

describe("the same design on Azure", () => {
  it("prices the engine's own quantities, and its AWS side is the production total", () => {
    const c = compareAzure(sampleW1())!;
    expect(c.aws + c.notPriced).toBeCloseTo(runEngine({ ...sampleW1(), profile: "production" }).monthlyCost.value!, 2);
    const api = c.lines.find((l) => l.id === "api1.instances")!;
    expect(api.azure).toBeCloseTo(5 * 730 * (0.0405 + 2 * 0.00445), 1); // five containers of 1 vCPU and 2 GB
    expect(c.lines.find((l) => l.id === "system.data_out")!.azure).toBeCloseTo(4204.8 * 0.087, 1);
    expect(c.notes.some((n) => /slows a burstable/.test(n))).toBe(true);
  });
  it("leaves a part without an equivalent out of both totals, and says how much it is", () => {
    const a = sampleW1();
    a.lineItems = [{ priceId: "waf.acl", quantity: 2 }];
    const c = compareAzure(a)!, base = compareAzure(sampleW1())!;
    expect(c).toMatchObject({ aws: base.aws, azure: base.azure, notPriced: 10 });
  });
  it("prices the newer parts that Azure sells the same way", () => {
    for (const [id, quantity, azure] of [["workflow", 1000, 25], ["events", 10, 6], ["dns.zone", 4, 2], ["nat.base", 2, 65.7], ["nat.data", 100, 4.5], ["email", 100, 25], ["auth", 1000, 16.25], ["stream.put", 100, 2.8]] as const) {
      const a = sampleW1(); a.lineItems = [{ priceId: id, quantity }];
      expect(compareAzure(a)!.azure - compareAzure(sampleW1())!.azure, id).toBeCloseTo(azure, 1);
    }
  });
  it("never changes the design or a verdict, and refuses an invalid design", () => {
    const a = sampleW1(), before = JSON.stringify(a);
    compareAzure(a);
    expect(JSON.stringify(a)).toBe(before);
    a.nodes[0].id = "";
    expect(compareAzure(a)).toBeNull();
  });
  it("maps only rows that exist, at finite prices", () => {
    for (const [id, r] of Object.entries(AZURE.rows)) { expect(priceFor(id, "production"), id).toBeDefined(); expect(Number.isFinite(r.price) && r.price >= 0, id).toBe(true); }
  });
});

describe("the same design in other AWS regions", () => {
  it("prices the engine's own quantities with that region's prices", () => {
    const c = compareRegions(sampleW1())!, mumbai = AWS_REGIONS.regions.find((r) => r.id === "ap-south-1")!;
    expect(c.home.cost).toBeCloseTo(runEngine({ ...sampleW1(), profile: "production" }).monthlyCost.value!, 2);
    // AWS's prices for Mumbai against N. Virginia, read 2026-12-23
    expect(mumbai.factor("sql.small")).toBeCloseTo(0.084 / 0.065, 6); expect(mumbai.factor("logs.ingest")).toBeCloseTo(0.67 / 0.5, 6);
    expect(mumbai.factor("compute.small")).toBeCloseTo((0.04256 + 2 * 0.004655) / (0.04048 + 2 * 0.004445), 5);
    const costs = c.regions.map((r) => r.cost); expect(costs).toEqual([...costs].sort((a, b) => a - b)); expect(c.regions).toHaveLength(6);
  });
  it("our price for us-east-1 is AWS's, for every row it compares", () => {
    for (const [id, p] of Object.entries(HOME.home)) expect(Math.abs(Number(priceFor(id, "production")!.price) - p), id).toBeLessThanOrEqual(Math.max(0.02 * p, 0.0051));
  });
  it("knows every part of the samples and every component there is", () => {
    for (const s of SAMPLES) for (const r of compareRegions(s.build())!.regions) expect(r.notPriced).toEqual([]);
    const base = sampleW1(), missing = new Set<string>();
    for (const t of REGISTRY) for (const tier of t.tiers) { const a = { ...base, nodes: [{ id: "x1", type: t.id, tier: { instanceSize: tier, replicas: 1 }, config: { capacityRpsPerReplica: 5000, consumerRatePerReplica: 5000 } }], edges: [] }; for (const r of compareRegions(a)?.regions ?? []) r.notPriced.forEach((n) => missing.add(n)); }
    expect([...missing]).toEqual([]);
  });
  it("counts a row without a price as here, and says so", () => {
    const a = sampleW1(); a.lineItems = [{ priceId: "lb.small", quantity: 1 }];
    const c = compareRegions(a)!, base = compareRegions(sampleW1())!;
    expect(c.regions[0].cost - base.regions[0].cost).toBeCloseTo(22.27, 2); expect(c.regions[0].notPriced).toHaveLength(1);
  });
});
