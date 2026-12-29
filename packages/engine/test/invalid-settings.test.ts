// Settings no figure can be worked out from, sizing in steps, and rules written in words.
import { describe, it, expect } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import { clone, finishPausing, readRules, refusedParts, needsConsistency, runArchitect, runEngine, runSteps, cheapestOneWayWork, finish, sampleW1, size, sizing, templateDraft } from "../src/index";

const node = (id: string, type: string, instanceSize: string, replicas: number, config: object = {}, more: object = {}) => ({ id, type, label: id, tier: { instanceSize, replicas }, config, ...more });
const design = (nodes: object[], edges: [string, string, string?, string?, number?][], workload: object = {}, more: object = {}) => ({
  id: "d", name: "d", priceBookVersion: "organizer-v1", capacityModelVersion: "capmodel-v2", profile: "standard", workload: { rps: 100, readRatio: 0.8, avgPayloadKB: 2, ...workload },
  constraints: { budgetMonthlyUSD: null, maxLatencyMs: null }, nodes, edges: edges.map(([from, to, traffic = "both", mode = "sync", ratio = 1]) => ({ from, to, traffic, mode, ratio })), ...more,
}) as unknown as Architecture;
const errors = (a: Architecture) => runEngine(a).issues.filter((i) => i.severity === "error");
const food = () => design([node("lb", "load_balancer", "lb.small", 1), node("api", "compute", "compute.small", 3), node("db", "relational_db", "sql.small", 1, { storageGb: 50 })], [["lb", "api"], ["api", "db"]], { rps: 400, peakMultiplier: 3 });

describe("settings no figure can be worked out from", () => {
  it.each(["two", [1, 2], {}, -2, 1.5, null])("azCount %j is refused", (azCount) => {
    expect(errors(design([node("a", "compute", "compute.small", 2, { azCount })], []))[0]).toMatchObject({ code: "INVALID_SETTING", nodeId: "a" });
  });
  it.each([{ cs2: 1e308 }, { baseLatencyMs: 1e308 }, { capacityRpsPerReplica: 1e307 }, { capacityRpsPerReplica: 1e-310 }, { work: { cpuMs: 1e-310 } }, { multiAZ: "false" }, { measured: { rps: 1e-310, tier: "compute.small" } }])("%j is refused", (config) => {
    expect(errors(design([node("a", "compute", "compute.small", 2, config)], [], {}, { profile: "production" })).map((i) => i.code)).toContain("INVALID_SETTING");
  });
  it("a share of traffic too large to add up is refused", () => {
    expect(errors(design([node("a", "load_balancer", "lb.small", 1, {}, { entryShare: 1e308 }), node("c", "compute", "compute.small", 4)], [["a", "c"]]))[0].code).toBe("INVALID_SETTING");
  });
  it("calls that multiply past what a number holds give an error, not a verdict", () => {
    const parts = Array.from({ length: 103 }, (_, i) => ({ ...node(`f${i}`, "serverless", "", 1), tier: { replicas: 1 } }));
    const r = runEngine(design(parts, parts.slice(1).map((n, i) => [`f${i}`, n.id, "both", "sync", 1000])));
    expect(r.verdict).toBe("INVALID");
    expect(r.issues.map((i) => i.code)).toContain("FIGURE_OUT_OF_RANGE");
  });
});

describe("what the engine says", () => {
  it("names the answer drawn back to the front as the connection to remove", () => {
    const e = errors(design([node("lb", "load_balancer", "lb.small", 1), node("api", "compute", "compute.small", 2), node("db", "relational_db", "sql.small", 1)], [["lb", "api"], ["api", "db"], ["db", "lb"]]))[0];
    expect(e).toMatchObject({ code: "NO_ENTRY_POINT", edgeId: "db~lb" });
    expect(e.message).toContain("from db to lb");
  });
  it("gives no availability to a design in which nothing is connected", () => {
    expect(runEngine(design([node("lb", "load_balancer", "lb.small", 1), node("api", "compute", "compute.small", 2)], [])).reliability.availability).toMatchObject({ value: null, state: "NOT_APPLICABLE" });
  });
  it("shows a broker's own backlog when it is the slow part behind another queue", () => {
    const r = runEngine(design([node("api", "compute", "compute.small", 60), node("q", "message_queue", "queue", 1), node("b", "message_broker", "broker.small", 1), node("w", "compute", "compute.small", 60, { consumerRatePerReplica: 1000 })],
      [["api", "q", "write"], ["q", "b", "write", "async"], ["b", "w", "write", "async"]], { rps: 2000, peakMultiplier: 4, readRatio: 0, peakDurationMin: 30, peakHoursPerMonth: 4 }));
    const drain = r.figures["node.b.drain.minutes"];
    if (drain?.value) expect(r.figures["node.b.backlog.peak"].value).toBeGreaterThan(0); else expect(r.figures["node.b.backlog.peak"].state).toBe(drain?.state);
  });
  it("bills the storage of a standby copy", () => {
    const at = (multiAZ: boolean) => runEngine(design([node("db", "relational_db", "sql.medium", 1, { multiAZ, storageGb: 100 })], [], {}, { profile: "advanced" })).figures["node.db.cost.storage"].value!;
    expect(at(true)).toBeCloseTo(2 * at(false), 6);
  });
  it("warns that a cache without a store has nowhere to send its misses", () => {
    const a = clone(sampleW1());
    a.nodes = a.nodes.filter((n) => n.id !== "db1"); a.edges = a.edges.filter((e) => e.from !== "db1" && e.to !== "db1");
    expect(runEngine(a).issues.map((i) => i.code)).toContain("CACHE_WITHOUT_STORE");
    expect(runEngine(sampleW1()).issues.map((i) => i.code)).not.toContain("CACHE_WITHOUT_STORE");
  });
});

describe("the Sizer in steps", () => {
  it("stops many times on the way and gives the same answer as in one go", async () => {
    const a = clone(sampleW1());
    a.workload.peakMultiplier = 4; a.constraints.maxLatencyMs = 200; a.constraints.requireN1 = true;
    let pauses = 0;
    const o = { mode: "optimise", enforceBudget: true, enforceLatency: true } as const, z = await finishPausing(sizing(a, o), async () => { pauses++; });
    expect(pauses).toBeGreaterThan(10);
    expect(z.result?.runHash).toBe(size(a, o).result?.runHash);
  });
});

describe("one part both ways", () => {
  it("W1 at 6×: the API on 13 medium or 26 small machines", () => {
    const at = runSteps(sampleW1(), [{ kind: "surge", level: 6 }], "optimise").arch, now = sampleW1().nodes.find((n) => n.id === "api1")!.tier;
    const cost = (way: "bigger" | "more") => runEngine(runSteps(at, finish(cheapestOneWayWork(at, "api1", way, now))!, "none").arch).monthlyCost.value;
    expect([cost("bigger"), cost("more")]).toEqual([607.42, 571.58]);
  });
});

describe("rules in words", () => {
  it.each(["no message queue or broker of any kind", "No message queues or brokers.", "We can't use a managed queue, and no Kafka.", "Kafka is off the table and queues are banned."])("both kinds of queue: %s", (t) => expect(refusedParts(t).types).toEqual(["message_broker", "message_queue"]));
  it.each([["Serverless is not allowed", "serverless"], ["No in-memory cache", "memory_cache"], ["Lambda must be avoided", "serverless"]])("%s", (t, type) => expect(refusedParts(t).absent).toEqual([type]));
  it("\"do not add a cache\" says nothing about the cache that is there", () => expect(refusedParts("do not add a cache")).toMatchObject({ types: ["memory_cache"], absent: [] }));
  it.each(["A seat must never be sold twice", "Never sell the same seat twice", "ACID transactions are required", "Reads must see the latest write"])("consistency: %s", (t) => expect(needsConsistency(t)).toBe(true));
  it.each(["How do we sell twice as much?", "Orders twice a day"])("not consistency: %s", (t) => expect(needsConsistency(t)).toBe(false));
  it("takes out a cache the requirement does not want, and says so", async () => {
    const r = await runArchitect(sampleW1(), { requirement: "No caching please." });
    expect(r.best!.nodes.some((n) => n.type === "memory_cache")).toBe(false);
    expect(r.explanation).toContain("taken out");
  });
  it("adds no queue of either kind when both are ruled out", async () => {
    const r = await runArchitect(food(), { requirement: "a cache is fine, but no message queue or broker of any kind." });
    expect(r.best!.nodes.some((n) => /^message_/.test(n.type))).toBe(false);
  });
  it("changes sizes only when told to", async () => {
    const r = await runArchitect(food(), { requirement: "Do not introduce any new components." });
    expect(r.changes).toEqual([]);
    expect(r.explanation).toContain("only the sizes may change");
  });
  it("quotes a rule it could not read", () => expect(readRules(sampleW1(), "Bookings must never be double-sold. Every page must be blue.").unread).toEqual(["Every page must be blue."]));
  it("keeps the part named, not another that shares a word with it", () => {
    const a = clone(sampleW1());
    a.nodes.find((n) => n.id === "db1")!.label = "Seat ledger"; a.nodes.find((n) => n.id === "cache1")!.label = "Seat map cache";
    expect(readRules(a, "The seat ledger must not be replaced.").constraints).toMatchObject([{ kind: "keep_component", node: "db1" }]);
  });
});

describe("drafts", () => {
  it("reads \"no reads\" and \"events/s\"", () => {
    expect(templateDraft("5000 writes per second from sensors, no reads").architecture.workload.readRatio).toBe(0);
    expect(templateDraft("An order system, 800 events/s").architecture.workload.rps).toBe(800);
  });
  it("says that the share of reads was assumed when devices send data", () => {
    expect(templateDraft("50,000 devices each send a reading every 10 seconds").form.diagnostics.map((d) => d.code)).toContain("READ_SHARE_ASSUMED");
  });
});
