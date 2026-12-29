// The worst path, caches beside a store, and settings of the wrong kind.
import { describe, expect, it } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";
import { runEngine } from "../src/index";

type Part = [id: string, type: string, size: string, copies: number, config?: object];
const design = (parts: Part[], links: [string, string, string?][], workload: object, constraints: object = {}) => ({
  id: "t", name: "t", profile: "standard", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION,
  nodes: parts.map(([id, type, instanceSize, replicas, config]) => ({ id, type, tier: { instanceSize, replicas }, config: config ?? {} })),
  edges: links.map(([from, to, traffic]) => ({ from, to, mode: "sync", traffic: traffic ?? "both", ratio: 1 })),
  workload: { rps: 1000, readRatio: 0.8, avgPayloadKB: 4, peakMultiplier: 1, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null, ...constraints },
}) as unknown as Architecture;
const codes = (a: Architecture) => runEngine(a).issues.map((i) => i.code);
const beside = (config: object, links: [string, string, string?][] = [["api", "c", "read"], ["api", "db"]]) =>
  design([["api", "compute", "compute.large", 2], ["c", "cache", "cache.small", 1, { cacheHitRatio: 0.8, ...config }], ["db", "relational_db", "sql.small", 1, { storageGb: 10 }]], links, {});

it("the worst path is one that a request can take: reads and writes are followed apart", () => {
  const r = runEngine(design(
    [["lb", "load_balancer", "lb.small", 1], ["rd", "compute", "compute.small", 1], ["wr", "compute", "compute.large", 1], ["core", "compute", "compute.large", 1], ["t", "nosql_db", "nosql", 1, { storageGb: 1 }], ["o", "object_storage", "objectstore", 1, { storageGb: 1 }]],
    [["lb", "rd", "read"], ["lb", "wr", "write"], ["rd", "core"], ["wr", "core"], ["core", "t", "read"], ["core", "o", "write"]], { rps: 450, readRatio: 0.5 }, { maxLatencyMs: 250 }));
  // a read: 1 + 20 ÷ 0.1 + 20 ÷ 0.55 + 5; a write takes 83.17 ms
  expect([r.verdict, r.latency.mean.value, r.latency.criticalPath]).toEqual(["FEASIBLE", 242.36, ["lb", "rd", "core", "t"]]);
});

describe("a cache beside its store", () => {
  const load = (a: Architecture) => runEngine(a).nodes.find((n) => n.nodeId === "db")!.totalRps.value;
  it("is named when nothing says which reads it answers", () => {
    expect([load(beside({})), codes(beside({})).includes("CACHE_TAKES_NOTHING")]).toEqual([1000, true]);
    expect([load(beside({ fronts: "db" })), codes(beside({ fronts: "db" }))]).toEqual([360, []]);
  });
  it("cannot answer reads for itself", () => expect(runEngine(beside({ fronts: "c" })).verdict).toBe("INVALID"));
  it("in front of the store it names, it draws no warning", () => {
    expect(codes(beside({ fronts: "db" }, [["api", "c", "read"], ["c", "db", "read"], ["api", "db", "write"]]))).toEqual([]);
  });
  it("behind a second cache, the store is found", () => {
    const two = design([["api", "compute", "compute.large", 2], ["c1", "cache", "cache.small", 1, { cacheHitRatio: 0.5 }], ["c2", "cache", "cache.small", 1, { cacheHitRatio: 0.6 }], ["db", "relational_db", "sql.small", 1, { storageGb: 10 }]], [["api", "c1"], ["c1", "c2"], ["c2", "db"]], { readRatio: 1 });
    expect([load(two), codes(two)]).toEqual([200, []]);
  });
});

describe("settings that are not what they should be", () => {
  it("text in place of true or false is refused", () => {
    expect(runEngine(design([["api", "compute", "compute.large", 2]], [], { includeTransferOut: "false" })).verdict).toBe("INVALID");
    expect(runEngine(design([["api", "compute", "compute.large", 2]], [], {}, { requireN1: "false" })).verdict).toBe("INVALID");
  });
  it("a missing number of copies is named", () => {
    const a = design([["api", "compute", "compute.large", 1]], [], {});
    delete (a.nodes[0].tier as { replicas?: number }).replicas;
    expect(codes(a)).toEqual(["MISSING_SETTING_DEFAULTED"]);
  });
  it("a closed loop is one error, not a warning for every part besides", () => {
    expect(codes(beside({ fronts: "db" }, [["api", "c", "read"], ["api", "db"], ["db", "api"]]))).toEqual(["NO_ENTRY_POINT"]);
  });
});
