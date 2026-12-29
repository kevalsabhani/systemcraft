// Designs, settings and drafts that do less than they seem to, and what the engine says about them.
import { describe, it, expect } from "vitest";
import type { ArchEdge, ArchNode, Architecture, Constraints, Workload } from "@systemcraft/shared";
import { runEngine, runArchitect, size, sampleW1, templateDraft, readNumber, draftSizingNote, applyMutation, layOut } from "../src";

type Part = [id: string, type: string, tier: string, replicas: number, storageGb?: number];
type Link = [from: string, to: string, mode?: "async"];
const design = (parts: Part[], links: Link[], workload: Partial<Workload> = {}, constraints: Partial<Constraints> = {}, profile = "standard") => ({
  id: "t", name: "t", profile, priceBookVersion: "organizer-v1", capacityModelVersion: "capmodel-v2",
  nodes: parts.map(([id, type, instanceSize, replicas, storageGb]) => ({ id, type, label: id, tier: { instanceSize, replicas }, config: storageGb ? { storageGb } : {}, position: { x: 0, y: 0 } })),
  edges: links.map(([from, to, mode]) => ({ from, to, mode: mode ?? "sync", traffic: "both", ratio: 1 })),
  workload: { rps: 100, readRatio: 0.8, avgPayloadKB: 2, peakMultiplier: 1, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null, ...constraints },
}) as unknown as Architecture;
const failed = (a: Architecture) => runEngine(a).checks.filter((c) => !c.passed).map((c) => c.id);

describe("parts with no connection", () => {
  const loose = (c: Partial<Constraints> = {}) => design([["a", "compute", "compute.small", 1], ["b", "relational_db", "sql.small", 1]], [], {}, c);
  it("with a latency limit there is nothing to time, and no crash", () => {
    const r = runEngine(loose({ maxLatencyMs: 100 }));
    expect(r.checks.find((c) => c.id === "latency")).toMatchObject({ passed: true, state: "NOT_APPLICABLE" });
  });
  it("nothing serves the traffic, so the design does not pass, and its cost is still given", () => {
    const r = runEngine(loose());
    expect([r.verdict, failed(loose())]).toEqual(["INFEASIBLE", ["capacity"]]);
    expect(r.monthlyCost.value).toBeGreaterThan(0);
  });
  it.each([null, undefined, 7, "x", []])("a design that is %j is INVALID, not a crash", (bad) => expect(runEngine(bad as never).verdict).toBe("INVALID"));
});

it("a queue that is not empty before the next peak never catches up", () => {
  const q = (w: Partial<Workload>, rps: number) => design([["s", "compute", "compute.large", 16], ["q", "message_queue", "queue", 1], ["k", "compute", "compute.small", 1]], [["s", "q"], ["q", "k", "async"]], { rps, readRatio: 0, ...w });
  const often = { peakMultiplier: 28.8, peakDurationMin: 10, peaksPerMonth: 730, completionWindowMin: 90 };
  const drain = (a: Architecture) => runEngine(a).checks.find((c) => c.id === "drain")!;
  // 56 minutes to clear a peak, inside the 90-minute window, but the next one comes after 50
  const a = q(often, 48);
  expect(drain(a).passed).toBe(false);
  expect(drain(a).message).toContain("before the next peak");
  expect(drain(q({ ...often, peaksPerMonth: 300 }, 48)).passed).toBe(true);
});

it("the latency limit is compared with the percentile the design asks for", () => {
  const a = (latencyStat?: "mean" | "p95") => design([["l", "load_balancer", "lb.small", 2], ["s", "compute", "compute.small", 5], ["d", "relational_db", "sql.medium", 1, 20]], [["l", "s"], ["s", "d"]], { rps: 900 }, { maxLatencyMs: 150, latencyStat });
  expect(runEngine(a()).verdict).toBe("FEASIBLE");
  const r = runEngine(a("p95")), c = r.checks.find((x) => x.id === "latency")!;
  expect([r.verdict, c.limiting?.figure, c.limiting?.value]).toEqual(["INFEASIBLE", "path.worst.p95", 229.66]);
  const s = size(a("p95"), { mode: "optimise", enforceLatency: true });
  expect(s.result?.verdict).toBe("FEASIBLE");
  expect(s.result!.figures["path.worst.p95"].value!).toBeLessThanOrEqual(150);
  expect(runEngine(design([["s", "compute", "compute.small", 1]], [], {}, { latencyStat: "median" as never })).verdict).toBe("INVALID");
});

it("a part working at exactly its full capacity does not pass, even when the target is 100%", () => {
  const cap = runEngine(design([["s", "compute", "compute.small", 1]], [], { rps: 10 })).nodes[0].capacity!.value!;
  expect(failed(design([["s", "compute", "compute.small", 1]], [], { rps: cap }, { maxUtilisation: 1 } as never))).toContain("capacity");
});

it("a share of the traffic on only some entry points is named as ignored; a refused part is the only thing named", () => {
  const two = design([["a", "compute", "compute.small", 2], ["b", "compute", "compute.small", 2], ["d", "relational_db", "sql.small", 1, 20]], [["a", "d"], ["b", "d"]]);
  two.nodes[0].entryShare = 0.9;
  expect(runEngine(two).issues.map((i) => i.code)).toContain("ENTRY_SHARE_IGNORED");
  const bad = design([["a", "compute", "nope", 1], ["d", "relational_db", "sql.small", 1, 20]], [["a", "d"]]);
  expect(runEngine(bad).issues.map((i) => i.code).filter((c) => /DISCONNECTED|UNREACHABLE|NO_ENTRY/.test(c))).toEqual([]);
});

describe("production billing", () => {
  const cost = (type: string, tier: string, kb: number) => {
    const line = (p: string) => runEngine(design([["s", "compute", "compute.large", 4], ["x", type, tier, 1]], [["s", "x"]], { rps: 10, readRatio: 0, avgPayloadKB: kb }, {}, p)).nodes.find((n) => n.nodeId === "x")!;
    return line("production").monthlyCost.value!;
  };
  it("a payload above one billing unit is billed as several", () => {
    expect(cost("event_bus", "events", 200) / cost("event_bus", "events", 64)).toBeCloseTo(4, 1);
    expect(cost("pubsub", "pubsub", 65)).toBeGreaterThan(cost("pubsub", "pubsub", 64) * 1.5);
  });
  it("a function pays for the time it waits for the parts it calls; the standard profile stays as the chart prices it", () => {
    const lines = (p: string) => runEngine(design([["f", "serverless", "function", 1], ["m", "ai_model", "model.micro", 1]], [["f", "m"]], { rps: 1 }, {}, p)).costLines.filter((l) => l.nodeId === "f" && l.priceId === "function.gb_second");
    expect(lines("production").map((l) => l.unitPrice)).toEqual([0.0000166667]);
    expect(lines("production")[0].costAlways).toBeGreaterThan(0);
    expect(lines("standard")).toEqual([]);
  });
});

it("an async connection into a queue is not told to insert a queue", () => {
  const r = runEngine(design([["s", "compute", "compute.small", 2], ["q", "message_queue", "queue", 1], ["k", "worker", "worker", 1]], [["s", "q", "async"], ["q", "k", "async"]]));
  expect(r.issues.map((i) => i.code)).toContain("ASYNC_INTO_QUEUE");
  expect(r.issues.map((i) => i.code)).not.toContain("ASYNC_WITHOUT_QUEUE");
});

describe("the Architect", () => {
  const ticket = (budgetMonthlyUSD: number, maxLatencyMs: number) => design([["l", "load_balancer", "lb.small", 1], ["t", "compute", "compute.medium", 2], ["d", "relational_db", "sql.small", 1, 200]], [["l", "t"], ["t", "d"]], { rps: 900, readRatio: 0.65, avgPayloadKB: 3 }, { budgetMonthlyUSD, maxLatencyMs });
  it("finds a saving that needs two changes together", async () => {
    const r = await runArchitect(design([["l", "load_balancer", "lb.small", 1], ["s", "compute", "compute.small", 2], ["d", "relational_db", "sql.small", 1, 120]], [["l", "s"], ["s", "d"]],
      { rps: 300, readRatio: 0.2, peakMultiplier: 2, peakDurationMin: 60, completionWindowMin: 240 }, { budgetMonthlyUSD: 900, maxLatencyMs: 300 }));
    expect([r.verdict, r.bestResult?.monthlyCost.value]).toEqual(["FEASIBLE", 189.69]);
    expect(r.pairsChecked).toBeGreaterThan(0);
  });
  it("over budget everywhere: names the design that misses the budget alone, and says what is proven", async () => {
    const r = await runArchitect(ticket(100, 60));
    expect([r.verdict, r.bestResult?.monthlyCost.value, r.bestResult?.checks.filter((c) => !c.passed).map((c) => c.id)]).toEqual(["INFEASIBLE", 421.19, ["budget"]]);
    expect(r.explanation).toMatch(/layouts tried is proven to miss a limit at every size\. This is not a proof for layouts that were not tried/);
  });
  it("too slow everywhere: gives the fastest that was found", async () => {
    expect((await runArchitect(ticket(700, 20))).explanation).toMatch(/No layout tried can meet the 20 ms limit: the fastest is .*, at 26\.18 ms/);
  });
});

describe("the draft reader", () => {
  const read = (t: string) => Object.fromEntries(templateDraft(t).form.stated.map((s) => [s.field, s.value]));
  it("reads a unit that touches its number", () => expect(read("A shop API at 700rps, 80% reads, 4KB payload, 120ms max, $600/mo")).toEqual({ rps: 700, budget: 600, readPct: 80, maxLatencyMs: 120, payloadKb: 4 }));
  it("reads numbers in words", () => expect(read("twelve hundred requests per second, doubling at peak, under $900 a month")).toEqual({ rps: 1200, peakMultiplier: 2, budget: 900 }));
  it("reads bursts of 6x", () => expect(read("300 requests/sec with bursts of 6x")).toEqual({ rps: 300, peakMultiplier: 6 }));
  it.each([["two thousand", 2000], ["seventy-five", 75], ["one hundred and fifty", 150], ["four", 4], ["4 or 5", null], ["none", null]])("%s → %s", (t, n) => expect(readNumber(t)).toBe(n));
  it("names a quantity in words it did not use, and the sizing note admits it", () => {
    const t = templateDraft("500 rps, three kilobytes each");
    expect(t.form.diagnostics.map((d) => d.code)).toContain("QUANTITY_NOT_USED");
    expect(draftSizingNote(t.sizerClaim, t.result, null, t.form.diagnostics)).toContain("one quantity in the requirement was not used");
    expect(draftSizingNote(t.sizerClaim, t.result, null, [])).not.toContain("not used");
  });
});

describe("settings that used to pass without a word", () => {
  const h1 = () => design([["l", "load_balancer", "lb.medium", 1], ["a", "compute", "compute.medium", 4], ["d", "relational_db", "sql.large", 1, 160]], [["l", "a"], ["a", "d"]], { rps: 1350, readRatio: 0.65 }, {});
  const codes = (x: unknown) => { const r = runEngine(x as Architecture); return [r.verdict, r.issues.filter((i) => i.severity !== "info").map((i) => i.code)]; };
  it("a value outside its list is refused", () => {
    expect(codes({ ...h1(), profile: "weird" })).toEqual(["INVALID", ["INVALID_SETTING"]]);
    const c = h1(); (c.nodes[1] as { commitment?: unknown }).commitment = "bogus"; expect(codes(c)).toEqual(["INVALID", ["INVALID_SETTING"]]);
    const e = h1(); (e.edges[0] as { locality?: unknown }).locality = "mars"; expect(codes(e)).toEqual(["INVALID", ["INVALID_SETTING"]]);
  });
  it("a missing rate or size is named as assumed", () => {
    expect(codes({ ...h1(), workload: { readRatio: 0.65 } })).toEqual(["FEASIBLE", ["MISSING_SETTING_DEFAULTED"]]);
    const n = h1(); delete (n.nodes[1] as { tier?: unknown }).tier; expect(codes(n)[1]).toContain("MISSING_SETTING_DEFAULTED");
  });
  it("a refused connection does not make its ends look unconnected", () => { const x = h1(); x.edges[1].ratio = -1; expect(codes(x)).toEqual(["INVALID", ["INVALID_SETTING"]]); });
  it("peaks longer than the month are pointed out", () => expect(codes({ ...h1(), workload: { rps: 100, readRatio: 0.65, avgPayloadKB: 2, peakMultiplier: 2, peakDurationMin: 120, peaksPerMonth: 1000 } })).toEqual(["FEASIBLE", ["PEAKS_OVERLAP"]]));
});

it("sample W1 is untouched by all of this", () => {
  const r = runEngine(sampleW1());
  expect([r.verdict, r.monthlyCost.value, r.latency.mean.value]).toEqual(["FEASIBLE", 322.15, 127.09]);
});

describe("drafts and swaps read well on the canvas", () => {
  it("a draft's parts run left to right along every connection, none on top of another", () => {
    const parts = ["load_balancer", "compute", "message_queue", "compute", "relational_db", "memory_cache"].map((type, i) => ({ id: `p${i}`, type, tier: { instanceSize: "x", replicas: 1 }, config: {} }) as ArchNode);
    const edges = [[0, 1], [1, 2], [2, 3], [3, 4], [1, 5], [5, 4]].map(([a, b]) => ({ from: `p${a}`, to: `p${b}`, mode: "sync" }) as ArchEdge);
    layOut(parts, edges);
    const at = new Map(parts.map((p) => [p.id, p.position!]));
    for (const e of edges) expect(at.get(e.to)!.x - at.get(e.from)!.x).toBeGreaterThanOrEqual(290);
    for (const a of parts) for (const b of parts) if (a !== b && a.position!.x === b.position!.x) expect(Math.abs(a.position!.y - b.position!.y)).toBeGreaterThanOrEqual(150);
  });
  it("a loop between parts still gets a layout", () => {
    const parts = ["a", "b"].map((id) => ({ id, type: "compute", tier: { instanceSize: "x", replicas: 1 }, config: {} }) as ArchNode);
    layOut(parts, [{ from: "a", to: "b", mode: "sync" }, { from: "b", to: "a", mode: "sync" }] as ArchEdge[]);
    expect(parts.every((p) => Number.isFinite(p.position!.x) && p.position!.x < 600)).toBe(true);
  });
  it("a part named after its kind is renamed when it is swapped, and a name of its own is kept", () => {
    const a = sampleW1(); const db = a.nodes.find((n) => n.id === "db1")!;
    db.label = "Relational Database (db)";
    const label = (x: typeof a) => { const r = applyMutation(x, { kind: "swap_type", node: "db1", toType: "nosql_db" }); return r.ok ? r.arch.nodes.find((n) => n.id === "db1")!.label : null; };
    expect(label(a)).toBe("NoSQL Database (db)");
    expect(label(sampleW1())).toBe("Bookings database");
  });
});

describe("settings and drawings that do less than they seem to are pointed out", () => {
  const d = (nodes: unknown[], edges: [string, string, object?][]) => ({ schemaVersion: "1", name: "t", nodes, edges: edges.map(([from, to, x]) => ({ from, to, mode: "sync", ...x })),
    workload: { rps: 200, readRatio: 0.8, payloadKb: 2 }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null } }) as unknown as Architecture;
  const n = (id: string, type: string, instanceSize: string, config = {}, extra = {}) => ({ id, type, tier: { instanceSize, replicas: 1 }, config, ...extra });
  const codes = (a: Architecture) => runEngine(a).issues.map((i) => i.code);
  const lb = n("lb", "load_balancer", "lb.small"), api = n("api", "compute", "compute.small"), api2 = n("api2", "compute", "compute.small");
  it("an entry part that calls itself: the loop is named, the rest is worked out", () => {
    const r = runEngine(d([lb, api], [["lb", "lb"], ["lb", "api"]]));
    expect(r.verdict).toBe("FEASIBLE");
    expect(r.issues.map((i) => i.code)).toContain("CYCLE_BROKEN");
    expect(r.nodes.find((x) => x.nodeId === "api")!.totalRps.value).toBe(200);
  });
  it("a hit ratio on a part that is not a cache", () => expect(codes(d([lb, { ...api, config: { cacheHitRatio: 0.9 } }], [["lb", "api"]]))).toContain("HIT_RATIO_IGNORED"));
  it("a load balancer that copies its traffic, but not one that shares it", () => {
    expect(codes(d([lb, api, api2], [["lb", "api"], ["lb", "api2"]]))).toContain("TRAFFIC_COPIED");
    expect(codes(d([lb, api, api2], [["lb", "api", { ratio: 0.5 }], ["lb", "api2", { ratio: 0.5 }]]))).not.toContain("TRAFFIC_COPIED");
    expect(codes(d([lb, api, api2], [["lb", "api", { traffic: "read" }], ["lb", "api2", { traffic: "write" }]]))).not.toContain("TRAFFIC_COPIED");
  });
  it("a cache set to answer for a store that its callers do not read", () => {
    const cache = n("c", "memory_cache", "cache.small", { cacheHitRatio: 0.8, fronts: "db" }), db = n("db", "relational_db", "sql.small", { storageGb: 10 });
    expect(codes(d([lb, api, cache, db], [["lb", "api"], ["api", "c"], ["api", "db"]]))).not.toContain("CACHE_FRONTS_NOTHING");
    expect(codes(d([lb, api, api2, cache, db], [["lb", "api"], ["lb", "api2"], ["api", "c"], ["api2", "db"]]))).toContain("CACHE_FRONTS_NOTHING");
  });
  it("a commitment in the standard profile", () => expect(codes(d([lb, n("api", "compute", "compute.small", {}, { commitment: "ri_1y" })], [["lb", "api"]]))).toContain("COMMITMENT_IGNORED"));
});
