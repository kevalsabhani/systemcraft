import { describe, expect, it } from "vitest";
import { buildForm, checkStated, chooseTemplate, layOut, parseRequirement, runArchitect, runEngine, sampleW1, statedLimits, store } from "../src";
import type { Architecture } from "@systemcraft/shared";

const n = (id: string, type: string, label: string, tier = "", replicas = 1, config = {}) => ({ id, type, label, tier: { instanceSize: tier, replicas }, config });
const e = (from: string, to: string, traffic = "both") => ({ from, to, mode: "sync", traffic, ratio: 1 });
const read = (text: string) => { const c = checkStated(text, parseRequirement(text)); return buildForm(c.stated, c.diagnostics, text); };
const values = (text: string) => Object.fromEntries(read(text).stated.map((s) => [s.field, s.value]));

describe("requirements and tidying", () => {
  it("reads how long a peak lasts and how often it comes, in words too", () => {
    expect(values("Ticket app, 500 rps, 6x traffic for 90 minutes, twelve match days a month.")).toMatchObject({ rps: 500, peakMultiplier: 6, peakDurationMin: 90, peaksPerMonth: 12 });
    expect(values("Orders at 40 requests per second with 5x peaks for 3 hours every Sunday.")).toMatchObject({ peakDurationMin: 180, peaksPerMonth: 4 });
    expect(values("200 rps, spikes to 3x for half an hour every Friday. Data is kept for two hours.")).toMatchObject({ peakDurationMin: 30, peaksPerMonth: 4 });
  });
  it("counts what each device sends, whatever it is called, and takes such traffic as mostly writes", () => {
    const text = "40,000 scooters, each sending one 1 KB message every 20 seconds, processed within ten minutes.";
    expect(values(text)).toMatchObject({ rps: 2000, payloadKb: 1, completionWindowMin: 10 });
    expect(read(text).assumed.find((x) => x.field === "readPct")?.value).toBe(20);
    expect(chooseTemplate(text)).toBe("queue");
  });
  it("rounds large values by the same rule as small ones", () => {
    expect(store(1.005)).toBe(1.01);
    for (const v of [1_234_567.005, 87_654_321.005]) expect(store(v)).toBeCloseTo(Math.round(v * 100 + 0.0001) / 100, 6);
  });
  it("keeps every part that the requirement says must stay", async () => {
    const a = { ...sampleW1(), nodes: [n("edge", "load_balancer", "Front door", "lb.small"), n("api", "compute", "Shop", "compute.small", 3), n("c", "memory_cache", "Cache", "cache.small", 1, { cacheHitRatio: 0.7 }), n("db", "relational_db", "Orders", "sql.medium", 1, { storageGb: 50 })],
      edges: [e("edge", "api"), e("api", "c", "read"), e("c", "db", "read"), e("api", "db", "write")], workload: { ...sampleW1().workload, rps: 300 } } as unknown as Architecture;
    const r = await runArchitect(a, { requirement: "Keep the load balancer, the cache and the relational database." });
    expect((r.best ?? a).nodes.map((x) => x.type)).toEqual(expect.arrayContaining(["load_balancer", "memory_cache", "relational_db"]));
  });
  it("tidies a wide design so that each cache stays beside its service", () => {
    const nodes = [n("lb", "load_balancer", "LB")], edges: ReturnType<typeof e>[] = [];
    for (let i = 0; i < 10; i++) { nodes.push(n(`s${i}`, "compute", `S${i}`), n(`c${i}`, "memory_cache", `C${i}`), n(`d${i}`, "relational_db", `D${i}`)); edges.push(e("lb", `s${i}`), e(`s${i}`, `c${i}`, "read"), e(`c${i}`, `d${i}`, "read"), e(`s${i}`, `d${i}`, "write")); }
    const a = { nodes, edges } as unknown as Architecture;
    layOut(a.nodes, a.edges);
    const y = (id: string) => a.nodes.find((x) => x.id === id)!.position!.y;
    for (let i = 0; i < 10; i++) expect(Math.abs(y(`s${i}`) - y(`c${i}`))).toBeLessThanOrEqual(75);
    expect(Math.abs(y("lb") - y("s4"))).toBeLessThanOrEqual(150);
  });
  it("still gives the scored figures", () => { const r = runEngine(sampleW1()); expect([r.monthlyCost.value, r.latency.mean.value]).toEqual([322.15, 127.09]); });
});

describe("the Architect reads the limits a requirement sets", () => {
  it.each([
    ["Keep the bill under $400 a month and answer within 120 ms.", { budgetMonthlyUSD: 400, maxLatencyMs: 120 }],
    ["It must survive losing one machine.", { requireN1: true }], ["No single point of failure, please.", { requireN1: true }],
    ["We pay $900 a month now.", {}], ["It need not survive losing a machine.", {}],
  ])("%s", (text, want) => expect(statedLimits(text).constraints).toEqual(want));
  it("and holds the design to them", async () => {
    const r = await runArchitect(sampleW1(), { requirement: "It must survive losing one machine." });
    expect(r.best!.constraints.requireN1).toBe(true);
    expect(r.bestResult!.reliability.resilient).toBe(true);
    expect(r.notes.join(" ")).toMatch(/Limits taken from your requirement/);
    expect(r.notes.join(" ")).not.toMatch(/Not read as a rule/);
  });
  it("half reads means half", () => expect(values("Chat for 5k requests per sec, half reads, triple at peak, max $4.5k/mo, 8KB")).toMatchObject({ rps: 5000, readPct: 50, peakMultiplier: 3, budget: 4500, payloadKb: 8 }));
});
