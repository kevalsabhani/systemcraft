// The component types beyond the base price chart: what each one bills, by hand from its price and its settings.
import { describe, it, expect } from "vitest";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK, REGISTRY, getType } from "@systemcraft/knowledge";
import type { Architecture, NodeConfig, Profile } from "@systemcraft/shared";
import { runEngine, size } from "../src/index";

/** 100 rps all month (262.8 million requests), 80% reads, 2 KB each, no peak. */
function behind(type: string, config: NodeConfig = {}, profile: Profile = "standard", replicas = 1, tier = getType(type)!.defaultTier): Architecture {
  return {
    id: "t", name: "t", profile, priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION,
    workload: { rps: 100, readRatio: 0.8, avgPayloadKB: 2, peakMultiplier: 1 }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null },
    nodes: [
      { id: "api", type: "compute", tier: { instanceSize: "compute.small", replicas: 1 }, config: {} },
      { id: "x", type, tier: { instanceSize: tier, replicas }, config },
    ],
    edges: [{ from: "api", to: "x", mode: "sync", traffic: "both" }],
  } as Architecture;
}
const lines = (a: Architecture) => { const r = runEngine(a); expect(r.verdict, JSON.stringify(r.issues)).not.toBe("INVALID"); return Object.fromEntries(r.costLines.filter((l) => l.nodeId === "x").map((l) => [l.id.split(".").pop(), l.cost.value])); };

describe("components beyond the catalogue", () => {
  it("every type runs in every profile", () => {
    for (const t of REGISTRY) for (const p of ["standard", "advanced", "production"] as const) {
      const r = runEngine(behind(t.id, {}, p));
      expect(r.verdict, `${t.id} ${p}: ${JSON.stringify(r.issues)}`).not.toBe("INVALID");
      expect(Number.isFinite(r.monthlyCost.value!), t.id).toBe(true);
    }
  });
  it("bills fixed monthly quantities and requests: a web firewall", () => {
    // $5 a list, $1 × 8 rules, 262.8 million × $0.60
    expect(lines(behind("firewall", { units: { rules: 8 } }))).toEqual({ access_list: 5, rules: 8, requests: 157.68 });
  });
  it("bills by what each request uses: workflow steps at the chart's price, and at AWS's in production", () => {
    // 262.8 million × 5 steps = 1,314,000 thousand steps, at $0.03 and $0.025
    expect(lines(behind("workflow"))).toEqual({ steps: 39420 });
    expect(lines(behind("workflow", {}, "production"))).toEqual({ steps: 32850 });
  });
  it("bills an AI model by its own input and output token prices", () => {
    // 262.8 million × 1,000 in = 262,800 million tokens × $0.06; × 300 out = 78,840 million × $0.24
    expect(lines(behind("ai_model"))).toEqual({ input_tokens: 15768, output_tokens: 18921.6 });
    expect(lines(behind("ai_model", { units: { tokens_out: 0 } }, "standard", 1, "model.micro"))).toEqual({ input_tokens: 9198 });
  });
  it("bills the data that passes through", () => {
    // 262.8 million × 2 KB = 525.6 GB × $0.045; two gateways
    expect(lines(behind("nat_gateway", {}, "production"))).toEqual({ gateways: 65.7, data: 23.65 });
    // 420.48 GB read × $0.03, 105.12 GB written × $0.06, 50 GB kept × $0.30
    expect(lines(behind("file_storage", { storageGb: 50 }))).toEqual({ storage: 15, reads: 12.61, writes: 6.31 });
  });
  it("bills the storage that DocumentDB's copies share once", () => {
    expect(lines(behind("document_db", { storageGb: 100, capacityRpsPerReplica: 500 }, "standard", 3)).storage).toBe(10);
  });
  it("sizes a stream by the documented rate of a shard, and by its bandwidth in production", () => {
    const a = behind("data_stream"); a.workload.rps = 2500; a.nodes[0].tier.replicas = 20;
    const shards = (x: Architecture) => size(x, { mode: "optimise" }).architecture!.nodes.find((n) => n.id === "x")!.tier.replicas;
    expect(shards(a)).toBe(3); // 2,500 of 3,000 a second is 83%, under the 85% target
    // production: 2,500 writes of 2 KB are 5 MB a second, and a shard takes 1 MB
    a.profile = "production"; a.workload.readRatio = 0;
    expect(shards(a)).toBe(5);
  });
  it("never changes the AI model to save money", () => {
    const s = size(behind("ai_model", {}, "production", 1, "model.pro"), { mode: "optimise" });
    expect(s.architecture!.nodes.find((n) => n.id === "x")!.tier.instanceSize).toBe("model.pro");
  });
  it("refuses a quantity the part does not have", () => {
    const r = runEngine(behind("firewall", { units: { tokens: 5 } }));
    expect(r.verdict).toBe("INVALID");
    expect(r.issues[0].message).toContain("tokens is not a quantity of Web Firewall");
  });
});
