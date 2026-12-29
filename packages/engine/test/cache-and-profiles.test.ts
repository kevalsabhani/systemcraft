// Caches beside a database, bills between peaks, rules a design already breaks, swaps and the refined profiles.
import { describe, expect, it } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import { getType, PRODUCTION_TYPES } from "@systemcraft/knowledge";
import { applyMutation, clone, commitmentFactor, confidence, needsConsistency, runArchitect, runEngine, sampleDataPipeline, sampleSaas, sampleW1, swapScenario, templateDraft } from "../src";

type Part = [id: string, type: string, size: string, copies: number, config?: object];
const make = (parts: Part[], edges: [string, string, string?][], workload: object, constraints: object = {}): Architecture => {
  const a = clone(sampleW1());
  a.nodes = parts.map(([id, type, instanceSize, replicas, config]) => ({ id, type, label: id, tier: { instanceSize, replicas }, config: config ?? {} })) as Architecture["nodes"];
  a.edges = edges.map(([from, to, traffic]) => ({ from, to, mode: "sync", traffic: traffic ?? "both", ratio: 1 })) as Architecture["edges"];
  a.workload = { ...a.workload, rps: 1000, readRatio: 0.6, peakMultiplier: 1, ...workload }; a.constraints = { budgetMonthlyUSD: null, maxLatencyMs: null, ...constraints } as Architecture["constraints"];
  return a;
};
/** the service asks the cache first and reads the database itself on a miss */
const aside = (...ratios: number[]) => make([["app", "compute", "compute.small", 8], ...ratios.map((r, i): Part => [`c${i}`, "memory_cache", "cache.small", 1, { cacheHitRatio: r, fronts: "db" }]), ["db", "relational_db", "sql.small", 1]],
  [...ratios.map((_, i): [string, string, string] => ["app", `c${i}`, "read"]), ["app", "db"]], {});

describe("a cache beside the database", () => {
  // 600 reads and 400 writes a second: the database gets the writes and the reads that no cache answered
  it.each([[[0], 1000, 200], [[0.5], 700, 140], [[1], 400, 80], [[0.5, 0.5], 550, 110]] as [number[], number, number][])("hit ratios %j leave the database %d requests a second", (ratios, rps, pct) => {
    const db = runEngine(aside(...ratios)).nodes.find((n) => n.nodeId === "db")!;
    expect([db.totalRps.value, db.utilisation!.value]).toEqual([rps, pct]);
  });
  it("says so when the cache also calls the database, which would count its misses twice", () => {
    const a = aside(0.5); a.edges.push({ from: "c0", to: "db", mode: "sync", traffic: "read", ratio: 1 });
    expect(runEngine(a).issues.map((i) => i.code)).toContain("MISSES_COUNTED_TWICE");
  });
});

describe("a bill that counts fewer copies between peaks", () => {
  it("warns when those fewer copies would miss the response-time limit", () => {
    const a = make([["lb", "load_balancer", "lb.small", 1], ["svc", "compute", "compute.small", 5], ["db", "relational_db", "sql.medium", 1]], [["lb", "svc"], ["svc", "db"]], { rps: 600, readRatio: 0.7, peakMultiplier: 1.4 }, { budgetMonthlyUSD: 900, maxLatencyMs: 100 });
    const r = runEngine(a);
    const quiet = clone(a); quiet.workload.peakMultiplier = 1; quiet.nodes[1].tier.replicas = 3;
    expect([r.verdict, runEngine(quiet).verdict]).toEqual(["FEASIBLE", "INFEASIBLE"]);
    expect(r.issues.map((i) => i.code)).toContain("SLOW_BETWEEN_PEAKS");
  });
  it("stays quiet on the samples", () => {
    for (const f of [sampleW1, sampleSaas, sampleDataPipeline]) expect(runEngine(f()).issues.map((i) => i.code)).not.toContain("SLOW_BETWEEN_PEAKS");
  });
});

describe("the Architect and a rule the design already breaks", () => {
  const strong = [{ kind: "require_strong_consistency" as const, node: "db1" }];
  it("takes out the cache that may answer with old data", async () => {
    const r = await runArchitect(sampleW1(), { constraints: strong });
    expect([r.verdict, r.bestResult!.monthlyCost.value]).toEqual(["FEASIBLE", 359.38]);
    expect(r.best!.nodes.some((n) => n.type === "memory_cache")).toBe(false);
    expect(r.explanation).toContain("did not keep strong consistency");
  });
  it("swaps back a store that is not strongly consistent", async () => {
    const swapped = applyMutation(sampleW1(), { kind: "swap_type", node: "db1", toType: "nosql_db" });
    if (!swapped.ok) throw new Error(swapped.reason);
    const r = await runArchitect(swapped.arch, { constraints: strong });
    expect(getType(r.best!.nodes.find((n) => n.id === "db1")!.type)!.attributes.consistency).toBe("strong");
  });
  it("says which rule is not met when no passing design keeps it", async () => {
    const a = sampleW1(); a.workload.peakMultiplier = 10; a.constraints.maxLatencyMs = 200;
    expect((await runArchitect(a, { constraints: strong })).notes.join(" ")).toMatch(/^Not met: strong consistency/);
  });
  it("names the percentile that the limit is for", async () => {
    const a = sampleW1(); a.constraints = { ...a.constraints, maxLatencyMs: 60, latencyStat: "p95" };
    expect((await runArchitect(a)).explanation).toMatch(/95th percentile/);
  });
});

describe("reading a requirement", () => {
  const field = (t: string) => Object.fromEntries(templateDraft(t).form.stated.map((s) => [s.field, s.value]));
  it("an hourly count of events", () => expect(field("2 million events per hour, stream to a database").rps).toBe(556));
  it.each([["3x evening peak lasting 3 hours at 300 rps", 3], ["500 rps, double at lunchtime", 2], ["2,000 rps with spikes to 12,000 rps for 20 minutes", 6]] as [string, number][])("a peak: %s", (t, k) => expect(field(t).peakMultiplier).toBe(k));
  it("a share written 90/10", () => expect(field("400 rps 90/10 read/write").readPct).toBe(90));
  it("a percentile in seconds", () => {
    const d = templateDraft("200 rps, latency 99th percentile 0.2s");
    expect([d.form.latencyStat, field("200 rps, latency 99th percentile 0.2s").maxLatencyMs]).toEqual(["p99", 200]);
  });
  it.each(["do not give up strong consistency", "Balances must always be correct", "eventual consistency is not acceptable", "Bookings must never be double-sold"])("needs consistency: %s", (t) => expect(needsConsistency(t)).toBe(true));
  it.each(["we do not need strong consistency", "eventual consistency is fine", "stale reads are fine", "I always want it cheap"])("does not: %s", (t) => expect(needsConsistency(t)).toBe(false));
});

describe("swapping a part", () => {
  const surge = () => { const a = sampleW1(); a.workload.peakMultiplier = 5; return a; };
  it("resizes every part that then fails, and says what keeping today's parts would cost", () => {
    const s = swapScenario(surge(), { kind: "swap_type", node: "db1", toType: "nosql_db" });
    expect([s.base.verdict, s.run.result.verdict, s.others, s.kept!.verdict]).toEqual(["INFEASIBLE", "FEASIBLE", true, "FEASIBLE"]);
  });
  it("leaves the other parts alone when they cope", () => expect(swapScenario(sampleW1(), { kind: "swap_type", node: "db1", toType: "nosql_db" })).toMatchObject({ others: false, kept: null }));
  it("puts a new cache between its neighbours, with room for the labels", () => {
    const a = make([["app", "compute", "compute.small", 5], ["db", "relational_db", "sql.small", 1]], [["app", "db"]], {});
    a.nodes[0].position = { x: 0, y: 0 }; a.nodes[1].position = { x: 260, y: 0 };
    const r = applyMutation(a, { kind: "insert_cache", before: "db" }); if (!r.ok) throw new Error(r.reason);
    const x = Object.fromEntries(r.arch.nodes.map((n) => [n.id, n.position!.x])), c = r.arch.nodes.find((n) => n.type === "memory_cache")!;
    expect(c.position!.x - x.app).toBeGreaterThan(230); expect(x.db - c.position!.x).toBeGreaterThan(230);
  });
});

describe("figures with one right answer by hand", () => {
  it("a one-year commitment only lowers the bill in the profiles that know its price", () => {
    const [app, db] = [getType("compute")!, getType("relational_db")!];
    expect([commitmentFactor(app, "ri_1y", "standard"), commitmentFactor(app, undefined, "production"), commitmentFactor(app, "ri_1y", "production"), commitmentFactor(db, "ri_1y", "production")]).toEqual([1, 1, 0.8, PRODUCTION_TYPES.relational_db!.commitment!.ri_1y!.value]);
  });
  it("the confidence of one part at 80% matches the share of a uniform ±20% spread that keeps it under 95%", () => {
    const c = confidence(make([["app", "compute", "compute.small", 1]], [], { rps: 200 }))!;
    // it passes while 80 ÷ x ≤ 95, so for x from 0.842 to 1.2 out of 0.8 to 1.2: 89.5%, give or take 200 draws
    expect(Math.abs(c.passPct - 89.5)).toBeLessThan(7);
  });
});

describe("the refined profiles", () => {
  const writeOnly = (profile: string, copies: number, config: object = {}) => ({ ...make([["app", "compute", "compute.large", 1], ["db", "relational_db", "sql.small", copies, config]], [["app", "db"]], { rps: 450, readRatio: 0, maxUtilisation: 0.95 }), profile }) as Architecture;
  const ms = (a: Architecture, id: string) => runEngine(a).nodes.find((n) => n.nodeId === id)!.latency.value;
  it.each([1, 2, 4])("a read replica does not speed up a database that only takes writes (%d copies)", (copies) => expect(ms(writeOnly("advanced", copies), "db")).toBe(50)); // 5 ÷ (1 − 0.9)
  it("replicas do speed up the reads", () => {
    const at = (copies: number) => { const a = writeOnly("advanced", copies); a.workload.readRatio = 0.9; a.workload.rps = 450 * copies; return ms(a, "db")!; };
    expect(at(2)).toBeLessThan(at(1));
  });
  it("a part's own variability counts with one copy too", () => {
    const one = (cs2?: number) => ms({ ...make([["app", "compute", "compute.small", 1, cs2 === undefined ? {} : { cs2 }]], [], { rps: 150 }), profile: "advanced" } as Architecture, "app");
    expect([one(), one(1), one(9)]).toEqual([50, 50, 170]); // 20 + 0.6 × 20 ÷ 0.4 × (1 + 9) ÷ 2
  });
  it("asks for a size only where there is a choice", () => {
    const a = make([["gw", "api_gateway", "apigw.tier1", 1], ["app", "compute", "compute.small", 5]], [["gw", "app"]], {});
    for (const n of a.nodes) delete (n.tier as { instanceSize?: string }).instanceSize;
    expect(runEngine(a).issues.filter((i) => i.code === "MISSING_SETTING_DEFAULTED").map((i) => i.nodeId)).toEqual(["app"]);
  });
});
