// The traffic a question names, the Advisor's advice, and false claims the gate must refuse.
import { describe, it, expect } from "vitest";
import { applyMutation, runArchitect, runEngine, sampleDataPipeline, sampleSaas, sampleW1, size, templateDraft } from "@systemcraft/engine";
import { checkGate, type GateContext } from "../src/grounding";
import { advisor } from "../src/ai";
import { askedSurge } from "../src/question";
import type { TraceStore } from "../src/traces";
import { gateExample } from "../src/gate-example";

const traces: TraceStore = { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] };
const ctx = { session: "gate-claims", traces };
const peak = (k: number) => { const a = sampleW1(); a.workload.peakMultiplier = k; return a; };

describe("the traffic a question names", () => {
  it.each([
    ["Can it handle 6,000 rps?", 1, 6], ["What if traffic goes up 250%?", 1, 3.5], ["What if we grow tenfold?", 1, 10], ["What if traffic doubles?", 1, 2],
    // growth is counted from today's peak; "a 6× surge" is six times normal traffic, as on screen
    ["What if traffic doubles?", 4, 8], ["What happens at a 6x surge?", 4, 6],
  ] as [string, number, number][])("%s with a peak of %d× is a %d× level", (q, now, level) => {
    expect(askedSurge(q, peak(now))).toMatchObject({ level });
  });
  it.each([["Can it handle 800 rps?", 1], ["What happens at a 3x surge?", 4]] as [string, number][])("%s with a peak of %d× is within the peak already planned for", async (q, now) => {
    expect(askedSurge(q, peak(now))).toMatchObject({ within: true });
    const r = await advisor(ctx, peak(now), q);
    expect(r.rendered).toContain("already plans for a peak of");
    expect(r.rendered).not.toContain("was not answered");
  });
});

describe("the Advisor's advice", () => {
  it.each(["Would a cache or NoSQL be better? We cannot accept stale reads.", "Would NoSQL help? Our reads must be strongly consistent."])("%s: an option that gives up strong consistency is not recommended", async (q) => {
    const r = await advisor(ctx, sampleW1(), q);
    // the sample reads through a cache, which may return old data too: only the design without it keeps the promise
    expect(r.runs.find((x) => x.alias === r.report!.recommended)!.label).toMatch(/^Remove Package catalogue cache/);
    expect(r.rendered).toContain("$359.38");
    expect(r.rendered).toContain("Not recommended here");
  });
  it("taking the cache out is worked out, with the traffic joined onto the direct call", async () => {
    const r = await advisor(ctx, sampleW1(), "Should we remove the cache?");
    expect(r.rendered).toContain("$359.38");
    expect(r.runs.find((x) => x.alias === r.report!.recommended)!.label).toBe("The current design");
    const out = applyMutation(sampleW1(), { kind: "bypass_node", node: "cache1" });
    expect(out.ok && runEngine(size(out.arch, { mode: "optimise" }).architecture!).monthlyCost.value).toBe(359.38);
  });
  it("a part the question rules out is left out", async () => {
    const r = await advisor(ctx, sampleW1(), "NoSQL or serverless without lambda at 3x?");
    expect(r.rendered).toContain("Left out, because the question rules it out");
    expect(r.runs.some((x) => /Serverless/.test(x.label))).toBe(false);
  });
  it("\"why is it slow\" names where the time goes, slowest part first", async () => {
    const r = await advisor(ctx, sampleSaas(), "Why is it slow?");
    expect(r.rendered).toMatch(/longest first:\n- Tenant services: 100\.00 ms/);
  });
});

describe("the gate, on false claims", () => {
  const { gate, arch } = gateExample();
  it.each([
    "The design is unfeasible.",
    "It costs {{f1}} for each user.",
    "{{f1}} covers the whole year.",
    "It adds a couple more milliseconds.",
    "It is many times slower.",
    "The database is close to full.",
    "Five should do.",
    "It costs {{f1}}{{f2}}.",
    "It costs {{f1}}.{{f2}} a month.",
    "The cost doubles.",
    "It costs twice as much.",
    "About a third of the budget is left.",
    "Latency halves.",
    "Three times the traffic would break it.",
    "It costs three hundred dollars.",
    "A dozen copies are needed.",
    "It is a couple of dollars cheaper.",
    "Costs rise tenfold.",
    "It costs CCCXXII dollars.",
    "It costs ３２２ dollars.",
    "It costs $٣٢٢.",
    "It costs 3 2 2 dollars.",
    "Roughly nine-tenths of requests hit the cache.",
    "Half of the load goes to the database.",
    "Costs a quarter less.",
    "The bill is in the low hundreds.",
    "It costs several hundred dollars.",
    "It is an order of magnitude cheaper.",
    "It quadruples the bill.",
    "It costs k322.",
    "The API serves one thousand requests a second.",
    "Costs under a grand a month.",
    "It has a 99.9% uptime.",
    "It handles thousands of requests a second.",
    "It costs zero.",
    "The database needs two more replicas.",
    "Most requests, four in five, are reads.",
    "It saves fifty percent.",
    "It takes a tenth of a second.",
    "It costs one-fifth more.",
    "Costs $½.",
    "It costs ③ dollars.",
    "It costs three-twenty-two.",
    "It costs 0x142 dollars.",
    "It costs trois cents dollars.",
    "It costs treble.",
    "It triples cost.",
    "The cost is twofold.",
    "The cost is about five hundred.",
    "It costs th\u200bree hundred dollars.",
    "It costs t-h-r-e-e hundred dollars.",
    "It is 2x cheaper.",
    "A score of servers is enough.",
    "The API runs at full capacity.",
    "It costs half a grand.",
    "The bill is six figures.",
    "It costs four figures a month.",
    "Single-digit milliseconds.",
    "It costs next to nothing.",
    "The cache absorbs nine in ten reads, so only one in five calls reaches the store.",
    "It uses four gigabits and needs eight gigs of memory.",
    "Nine in ten calls stop at the service, and five services share the work.",
    "Nine in ten reads stop at the cache.",
    "three out of four reads",
    "about two in three writes wait",
    "The ratio is ten to one.",
    "run six databases",
    "seven caches and nine gateways",
    "Use four-way replication.",
    "Keep one replica.",
    "One in five requests waits.",
    "It is a zero-cost change.",
    "A quad-core machine.",
    "Use dual-node brokers.",
    "It is in the thirties.",
    "one cache and two databases",
    "Two options out of five pass.",
    "Two of the parts are full.",
    "Run it in two regions.",
    "The couple that fail.",
  ])("refuses: %s", (t) => expect(checkGate(t, gate, arch).ok).toBe(false));
  it.each([
    "Look at it again in a few months.",
    "It costs {{f1}}, and it is {{verdict:base}}.",
    "Keep the design.",
    "The first option is simpler than the second.",
    "One reason is the cache.",
    "It does not scale to zero.",
    "Both options pass.",
    "The two options differ in cost.",
    "It adds one more part to run.",
    "There is no third option.",
    "At peak the database is the busiest part.",
    "Use DynamoDB on-demand mode.",
    "The S3 bucket holds the images.",
    "A single writer limits it.",
    "This is the first part to give way.",
    "Split the load between both.",
    "Half-open connections pile up.",
    "Compare the two options.",
    "There are two options.",
    "The two differ in cost.",
    "Either of the two.",
    "Two reasons decide it.",
    "It survives losing one replica.",
    "one of the parts",
    "No one part is the cause.",
    "A three-tier design.",
    "Requests go one by one.",
    "One queue takes the writes.",
    "Each one is sized alone.",
    "Use a two-phase commit.",
    "Is one in the same region?",
    "More than one region is not modelled.",
  ])("allows: %s", (t) => expect(checkGate(t, gate, arch).violations ?? []).toEqual([]));
  it("a claim that everything passes is refused when a design shown fails", () => {
    const failing: GateContext = { ...gate, runs: new Map([...gate.runs.keys()].map((k) => [k, "INFEASIBLE"])) };
    for (const t of ["It is viable and passes everything.", "All designs pass, including the current one."]) expect(checkGate(t, failing, arch).ok, t).toBe(false);
  });
});

describe("the draft reads what the requirement states", () => {
  const stated = (q: string) => Object.fromEntries(templateDraft(q).form.stated.map((s) => [s.field, s.value]));
  it("a rate at peak is a peak multiplier", () => expect(stated("Parking app: 200 rps normally, 1,000 rps at peak, 80% reads")).toMatchObject({ rps: 200, peakMultiplier: 5 }));
  it("a read to write ratio is a share of reads", () => expect(stated("Shop with 9:1 read to write, 400 rps")).toMatchObject({ readPct: 90 }));
  it("work done in the background gets a queue", () => expect(templateDraft("Claims portal, 30 rps. Claims are processed in the background by workers").architecture!.nodes.some((n) => /queue|broker/.test(n.type))).toBe(true));
  it("writes only: no cache", () => expect(templateDraft("Webhook receiver, 50 rps, writes only").architecture!.nodes.some((n) => /cache/.test(n.type))).toBe(false));
});

describe("the Architect", () => {
  it("takes a cache out when the design is cheaper without it", async () => {
    const a = sampleW1(); a.workload.rps = 300;
    const r = await runArchitect(a);
    expect([r.verdict, r.bestResult!.monthlyCost.value]).toEqual(["FEASIBLE", 153.8]);
  });
  it("says so when a requirement was not met by the starting design either", async () => {
    const r = await runArchitect(sampleDataPipeline(), { constraints: [{ kind: "limit_ops_effort", node: "broker1" }] });
    expect(r.notes.join(" ")).toMatch(/Not met: .* as in the design you started from/);
  });
});
