// AWS limits (production profile), worked out by hand from AWS's documented numbers.
import { describe, it, expect } from "vitest";
import type { ArchEdge, ArchNode, Architecture } from "@systemcraft/shared";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";
import { computeRunHash, maxConnections, runEngine, sampleW1, size } from "../src";
import { getType } from "@systemcraft/knowledge";

const node = (id: string, type: string, instanceSize: string, replicas = 1, config: ArchNode["config"] = {}): ArchNode => ({ id, type, tier: { instanceSize, replicas }, config });
const chain = (nodes: ArchNode[], workload: Partial<Architecture["workload"]> = {}): Architecture => ({
  id: "t", profile: "production", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION, nodes,
  edges: nodes.slice(1).map((n, i): ArchEdge => ({ from: nodes[i].id, to: n.id, mode: "sync" })),
  workload: { rps: 1000, readRatio: 0.5, avgPayloadKB: 1, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null },
});
const limit = (a: Architecture, id: string) => {
  const r = runEngine(a);
  if (r.verdict === "INVALID") throw new Error(r.issues.map((i) => i.message).join(" "));
  return r.limits!.find((l) => l.id === id);
};
const gw = () => node("gw", "api_gateway", "apigw.tier1"), fn = (id = "fn") => node(id, "serverless", "function"), table = () => node("t1", "nosql_db", "nosql.read");
const db = (size = "sql.small", config: ArchNode["config"] = {}) => node("db", "relational_db", size, 1, { storageGb: 10, ...config });

describe("account quotas", () => {
  it("API requests: 10,000 a second passes, 12,000 fails, and a raised quota passes again", () => {
    expect(limit(chain([gw(), table()], { rps: 10_000, readRatio: 1 }), "api_requests")!.passed).toBe(true);
    const a = chain([gw(), table()], { rps: 6000, peakMultiplier: 2, readRatio: 1 });
    const r = runEngine(a);
    expect(r.verdict).toBe("INFEASIBLE");
    expect(r.checks.find((c) => c.id === "limits")!.limiting).toEqual({ nodeId: "gw", figure: "limit.api_requests", value: 12_000, limit: 10_000 });
    a.quotas = { api_requests: 20_000 };
    expect(runEngine(a).verdict).toBe("FEASIBLE");
  });
  it("counts every API in the account together", () => {
    const a = chain([gw(), table()], { rps: 12_000, readRatio: 1 });
    a.nodes.push({ ...gw(), id: "gw2" });
    a.edges.push({ from: "gw2", to: "t1", mode: "sync" });
    const l = limit(a, "api_requests")!;
    expect(l.used.value).toBe(12_000);
    expect(l.nodeIds).toEqual(["gw", "gw2"]);
  });
  it("functions at once: requests × running time, waiting included", () => {
    const r = runEngine(chain([fn(), table()], { rps: 2000 }));
    const ms = (id: string) => r.nodes.find((n) => n.nodeId === id)!.latency.value!;
    expect(r.limits!.find((l) => l.id === "function_concurrency")!.used.value).toBe(Math.max((2000 * (ms("fn") + ms("t1"))) / 1000, 200));
  });
  it("a very short function still counts one for every 10 requests a second", () => {
    const f = fn(); f.config.baseLatencyMs = 1;
    expect(limit(chain([f], { rps: 5000 }), "function_concurrency")!.used.value).toBe(500);
  });
  it("table units: 5,000 writes of 9 KB are 45,000 write units, over 40,000", () => {
    const l = limit(chain([table()], { rps: 10_000, avgPayloadKB: 9 }), "t1.table_write_units")!;
    expect([l.used.value, l.passed]).toEqual([45_000, false]);
    expect(limit(chain([table()], { rps: 10_000, avgPayloadKB: 9 }), "t1.table_read_units")!.used.value).toBe(15_000);
  });
});

describe("payload, network and connections", () => {
  it("a 500 KB item does not fit in the NoSQL table", () => {
    expect(limit(chain([table()], { avgPayloadKB: 500 }), "t1.payload")!.passed).toBe(false);
    expect(limit(chain([table()], { avgPayloadKB: 400 }), "t1.payload")!.passed).toBe(true);
  });
  it("cache bandwidth: 1,000 reads × 0.8 hits × 50 KB × 8 bits = 0.32 Gbps, over 0.256 on the small node", () => {
    const a = chain([node("api", "compute", "compute.large", 4), node("c", "memory_cache", "cache.small", 1, { cacheHitRatio: 0.8 }), db("sql.large")], { readRatio: 1, avgPayloadKB: 50 });
    const l = limit(a, "c.network")!;
    expect([l.used.value, l.limit, l.passed]).toEqual([0.32, 0.256, false]);
    a.nodes[1].tier.replicas = 2;
    expect(limit(a, "c.network")!.used.value).toBe(0.16);
  });
  it("PostgreSQL connections: 4 GiB ÷ 9,531,392 bytes = 450", () => {
    expect(maxConnections(getType("relational_db")!, "sql.small", {})).toBe(450);
    expect(maxConnections(getType("relational_db")!, "sql.large", {})).toBe(1802);
    expect(maxConnections(getType("relational_db")!, "sql.small", { pooler: true })).toBeNull();
  });
  it("50 tasks × 10 connections overrun the small database; a pooler lifts the limit and is billed", () => {
    const a = chain([node("api", "compute", "compute.small", 50), db()], { rps: 100 });
    expect([limit(a, "db.connections")!.used.value, limit(a, "db.connections")!.passed]).toEqual([500, false]);
    a.nodes[1].config.pooler = true;
    const r = runEngine(a);
    expect(r.limits!.some((l) => l.id === "db.connections")).toBe(false);
    expect(r.costLines.find((l) => l.id === "db.pooler")!.cost.value).toBe(21.9); // 2 vCPU × 730 × $0.015
  });
  it("sees the callers behind a cache once", () => {
    const a = sampleW1(); a.profile = "production";
    expect(limit(a, "db1.connections")!.used.value).toBe(50); // 5 tasks × 10
  });
});

describe("the Sizer respects the limits", () => {
  it("picks a cache node with enough bandwidth", () => {
    const a = chain([node("api", "compute", "compute.small", 6), node("c", "memory_cache", "cache.small", 1, { cacheHitRatio: 0.8 }), db("sql.medium")], { readRatio: 1, avgPayloadKB: 50 });
    const z = size(a, { mode: "optimise" });
    expect(z.result!.verdict).toBe("FEASIBLE");
    expect(z.result!.limits!.find((l) => l.id === "c.network")!.passed).toBe(true);
  });
  it("sizes the database for the connections its callers open, and does not call that proven", () => {
    const api = node("api", "compute", "compute.small", 1, { dbConnections: 200 });
    const z = size(chain([api, db()], { rps: 500 }), { mode: "optimise" });
    expect(z.result!.verdict).toBe("FEASIBLE");
    const l = z.result!.limits!.find((x) => x.id === "db.connections")!;
    expect(l.used.value!).toBeLessThanOrEqual(l.limit);
    expect(z.cost).toBe(z.result!.monthlyCost.value);
    if (z.cost !== z.lowerBound) expect(z.claim).toBe("best_found");
  });
  it("proves a quota cannot be met by resizing", () => {
    const z = size(chain([gw(), table()], { rps: 12_000 }), { mode: "optimise" });
    expect(z.claim).toBe("proven_infeasible");
    expect(z.certificate!.kind).toBe("limits");
  });
});

describe("production defaults", () => {
  it("aims for 70% load unless the design says otherwise", () => {
    const a = sampleW1(); a.profile = "production"; a.constraints.budgetMonthlyUSD = null;
    expect(runEngine(a).figures["input.target_utilisation"].value).toBe(70);
    expect(runEngine(a).verdict).toBe("INFEASIBLE"); // its API and database run at 80%
    a.constraints.maxUtilisation = 0.95;
    const r = runEngine(a);
    expect(r.verdict).toBe("FEASIBLE");
    expect(r.issues.some((i) => i.code === "LATENCY_ABOVE_SAFE_LOAD")).toBe(true);
  });
  it("a load balancer has no capacity limit", () => {
    const a = chain([node("lb", "load_balancer", "lb.small"), table()], { rps: 9000 });
    expect(runEngine(a).nodes[0].utilisation?.value ?? null).toBeNull();
    a.profile = "standard";
    expect(runEngine(a).checks.find((c) => c.id === "capacity")!.passed).toBe(false);
  });
  it("a measured capacity replaces the chart's and scales the other sizes", () => {
    const m = { rps: 1000, tier: "sql.small" }; // the chart says 500
    const cap = (size: string) => runEngine(chain([db(size, { measured: m })], { rps: 100 })).nodes[0].capacity!.value;
    expect(cap("sql.small")).toBe(1000);
    const chart = (id: string) => BASE_PRICE_BOOK.rows.find((r) => r.id === id)!.capacityRps!;
    expect(cap("sql.medium")).toBe((1000 * chart("sql.medium")) / chart("sql.small"));
    for (const bad of [{ rps: 0, tier: "sql.small" }, { rps: 5, tier: "cache.small" }, 7]) expect(runEngine(chain([db("sql.small", { measured: bad as never })])).verdict).toBe("INVALID");
  });
  it("refuses a quota that does not exist or is not a positive number", () => {
    for (const q of [{ api_requests: 0 }, { nonsense: 5 }, [], "x"]) { const a = chain([gw(), table()]); a.quotas = q as never; expect(runEngine(a).verdict, JSON.stringify(q)).toBe("INVALID"); }
  });
});

describe("other profiles are untouched", () => {
  it("no limits check, and production settings do not change the result", () => {
    const plain = runEngine(sampleW1());
    const a = sampleW1();
    a.quotas = { api_requests: 1 };
    const r = runEngine(a);
    expect(r.limits).toBeUndefined();
    expect(r.checks.map((c) => c.id)).toEqual(["capacity", "drain", "budget", "latency"]);
    expect(computeRunHash(a)).toBe(plain.runHash);
    expect(r.monthlyCost.value).toBe(322.15);
  });
});
