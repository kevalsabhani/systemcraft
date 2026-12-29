// The Advisor compares like with like; component names, the gate and drafts in the user's own words.
import { describe, it, expect } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import { runEngine, sampleW1, templateDraft, mutationId, parseMutationId, applyMutation, runArchitect } from "@systemcraft/engine";
import { checkGate, type GateContext } from "../src/grounding";
import { advisor, architect, askedLevel, decisionReport, checkExplanationChanges, checkRationale } from "../src/ai";
import type { TraceStore } from "../src/traces";
import { gateExample } from "../src/gate-example";

const traces: TraceStore = { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] };
const ctx = { session: "advisor-comparisons", traces };
type Part = [string, string, string, string, number, number?];
const design = (parts: Part[], links: [string, string][], workload: object, constraints: object = {}) => ({
  id: "t", name: "t", profile: "standard", nodes: parts.map(([id, type, label, instanceSize, replicas, storageGb]) => ({ id, type, label, tier: { instanceSize, replicas }, config: storageGb ? { storageGb } : {}, position: { x: 0, y: 0 } })),
  edges: links.map(([from, to]) => ({ from, to, mode: "sync", traffic: "both", ratio: 1 })), workload: { avgPayloadKB: 2, peakMultiplier: 1, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null, ...constraints },
}) as unknown as Architecture;
const clinic = () => design([["l", "load_balancer", "Entry", "lb.small", 1], ["a", "compute", "Appointments", "compute.medium", 3], ["r", "compute", "Records", "compute.small", 3], ["apptdb", "relational_db", "Appointment DB", "sql.medium", 1, 100], ["recdb", "relational_db", "Records DB", "sql.medium", 1, 100]],
  [["l", "a"], ["a", "r"], ["a", "apptdb"], ["r", "recdb"]], { rps: 250, readRatio: 0.7 }, { budgetMonthlyUSD: 900 });

describe("the Advisor compares like with like", () => {
  it("a change of parts stands beside the same parts at their cheapest sizes, and the cheaper of them is advised", async () => {
    const r = await advisor(ctx, clinic(), "Should we replace the Appointment DB with DynamoDB or keep Postgres?");
    const same = r.runs.find((x) => /^The same components/.test(x.label))!, swap = r.runs.find((x) => /NoSQL/.test(x.label))!;
    expect(same.totalCost!).toBeLessThan(swap.totalCost!);
    expect(r.runs.find((x) => x.alias === r.report!.recommended)!.label).toBe(same.label);
  });
  it.each(["Should we queue the writes into Records DB?", "Should we add read replicas to the Records DB?"])("%s acts on that database", async (q) => {
    const r = await advisor(ctx, clinic(), q);
    expect(r.runs.some((x) => /Records DB|recdb/.test(x.label))).toBe(true);
    expect(r.runs.some((x) => /apptdb|Appointment DB/.test(x.label))).toBe(false);
  });
  it.each([["Can we make this 2x cheaper?", null], ["Would a 2x bigger database help?", null], ["Is 5x more storage a problem?", null], ["What happens at 4x traffic?", 4], ["Can it survive 6x?", 6], ["Is it fine with 3x more users?", 3], ["NoSQL for a 2.5× peak?", 2.5]])("%s → %s", (q, k) => expect(askedLevel(q)).toBe(k));
  it("a part the question rules out is never offered", async () => {
    for (const q of ["How can we make this cheaper while keeping strong consistency and no cache?", "Do not add a cache. How can we survive a 3x surge?", "How can we make this cheaper without adding a cache?"]) {
      const r = await advisor(ctx, clinic(), q);
      expect(r.runs.flatMap((x) => x.mutations).join()).not.toMatch(/insert_cache/);
      expect(r.rendered).toMatch(/rules it out: In-Memory Cache/);
    }
  });
  it("two options that are one design are listed once", async () => {
    const a = sampleW1(); a.workload.rps = 30_000;
    const r = await advisor(ctx, a, "Can sharding fix this, or should we use DynamoDB?");
    const names = r.report!.options.map((o) => r.report!.labels[o]);
    expect(new Set(names).size).toBe(names.length);
    expect(r.rendered).toMatch(/[Ss]harding/);
  });
  it("answers what losing a copy does, and where the time goes", async () => {
    expect((await advisor(ctx, sampleW1(), "Does it survive losing a replica?")).rendered).toMatch(/^No\. .*no second replica/);
    expect((await advisor(ctx, sampleW1(), "Why is the worst path slow?")).rendered).toMatch(/The slowest route is .*Booking API/);
  });
  it("an empty design is called empty", async () => { const a = sampleW1(); a.nodes = []; a.edges = []; expect((await advisor(ctx, a, "Is it OK?")).rendered).toContain("design is empty"); });
});

describe("component names are the user's own words", () => {
  it.each(["Aurora PostgreSQL 16", "Database 2", "Double cache", "データベース", "{{f1}}", "$5 store"])("%s breaks no answer", async (label) => {
    const a = sampleW1(); a.nodes.find((n) => n.id === "db1")!.label = label;
    for (const q of ["Should we move to NoSQL?", "How can we make this cheaper?", "Is this ok?"]) expect((await advisor(ctx, a, q)).grounding.ok).toBe(true);
    const steps = [{ kind: "mutation" as const, id: "swap_type:db1:nosql_db" }];
    const r = await decisionReport(ctx, a, [{ label: "Option 5", steps: [], sizing: "none" }, { label: `Swap ${label}`, steps, sizing: "optimise" }]);
    expect([r.grounding.ok, /\{\{/.test(r.rendered)]).toEqual([true, false]);
  });
});

describe("the gate", () => {
  const usd = (run: string, value: number) => ({ kind: "figure" as const, run, figure: "total.cost", value, unit: "usd_per_month", text: `$${value}.00` });
  const c = (over: Partial<GateContext> = {}): GateContext => ({
    handles: { f1: usd("base", 100), f2: usd("a", 150), f3: usd("b", 400), f4: { kind: "figure", run: "a", figure: "node.api1.utilisation.sync", value: 80, unit: "percent", text: "80.00%" }, cmp1: { kind: "comparison", run: "a→b", figure: "total.cost", value: 250, unit: "usd_per_month", text: "+$250.00" } },
    nodes: new Map([["api1", "Booking API"], ["db1", "Bookings database"]]), runs: new Map([["base", "FEASIBLE"], ["a", "FEASIBLE"], ["b", "INFEASIBLE"]]),
    runInfo: new Map([["base", { label: "The current design", cost: 100, failed: [], peak: 1, busiest: ["api1"] }], ["a", { label: "Keep the design", cost: 150, failed: [], peak: 3, busiest: ["api1"] }], ["b", { label: "Swap to NoSQL", cost: 400, failed: ["budget"], peak: 3, busiest: ["api1"] }]]), ...over,
  });
  const ok = (s: string, over = {}) => checkGate(s, c(over)).ok;
  it.each(["It runs at three-fourths of capacity.", "One more replica will cost zero dollars.", "The bill is MCC dollars.", "It costs umpteen dollars.", "It saves quadruply.", "It trebles.", "It takes an hour.", "viii replicas", "XL replicas", "🔟 copies", "💯 sure", "⚅ copies", "quarante serveurs", "zwanzig Server", "doppelt so viel", "el doble", "पाँच गुना", "半分", "It costs nothing.", "The change is free.", "as much again", "the tenth cheapest", "a gross of tasks", "a duo of tasks", "in triplicate", "tens of dollars", "a buck", "a tenner"])("refuses the quantity: %s", (s) => expect(ok(s)).toBe(false));
  it.each(["Double bookings are the risk.", "It leaves half-open connections.", "It costs {{f1}} a month.", "Day-to-day work stays low.", "Read replicas help during peak hours.", "The second option needs less work.", "It is free of the old limits."])("allows: %s", (s) => expect(checkGate(s, c()).violations).toEqual([]));
  it.each(["NoSQL is cheaper than keeping the relational database.", "The current design already carries the surge as it stands, at {{f1}}.", "Keeping it saves {{f2}} a month.", "Run b passes every check.", "It is {{verdict:b}} at {{f1}}.", "It costs {{f1}} per annum.", "Each request costs {{f1}}.", "At {{f4}}, Bookings database is the busiest."])("refuses the false claim: %s", (s) => expect(ok(s)).toBe(false));
  it.each(["Run b is dearer than run a, by {{cmp1}}.", "Run a passes every check.", "At {{f4}}, Booking API is the busiest.", "Keep the design copes with the surge at {{f2}}.", "Keeping SQL is cheaper: NoSQL adds {{cmp1}}."])("allows the true one: %s", (s) => expect(checkGate(s, c()).violations).toEqual([]));
  it("text and recommendation must agree", () => {
    expect(ok("I recommend run b: move the database to NoSQL.", { recommended: "a" })).toBe(false);
    expect(ok("I recommend run a.", { recommended: "a" })).toBe(true);
  });
});

it("an explanation cannot claim a change nobody made, whatever its words", () => {
  const t = { nodes: [{ key: "a", type: "compute" }, { key: "c", type: "memory_cache" }, { key: "d", type: "relational_db" }], edges: [] };
  const ok = (s: string) => checkExplanationChanges(s, new Set(["m1"]), []).ok && checkRationale(s, t).length === 0;
  for (const s of ["Ticket ledger now runs as DynamoDB.", "The winning design goes with a queue ahead of the ledger.", "Kafka now sits between the service and the ledger.", "The ledger is on a larger tier with a standby."]) expect([s, ok(s)]).toEqual([s, false]);
  for (const s of ["The change {{m1}} keeps the bill within the budget.", "The database stays the part to watch."]) expect([s, ok(s)]).toEqual([s, true]);
});

describe("the draft reader", () => {
  const read = (t: string) => Object.fromEntries(templateDraft(t).form.stated.map((s) => [s.field, s.value]));
  it.each([["budget is $30,000 a year", 2500], ["$20 per day", 608.33], ["two and a half thousand dollars a month", 2500], ["an annual budget of $12,000", 1000], ["$500/month", 500], ["$3,000 budget", 3000]])("%s → %s a month", (t, v) => expect(read(t).budget).toBe(v));
  it.each([["answers within half a second", 500], ["responds within a second", 1000], ["sub-second answers", 1000], ["under two seconds", 2000], ["under 250 ms", 250]])("%s → %s ms", (t, v) => expect(read(t).maxLatencyMs).toBe(v));
  it.each([["a write-only log", 0], ["all writes", 0], ["a read-only catalogue", 100], ["with a read-only replica", undefined]])("%s → %s%% reads", (t, v) => expect(read(t).readPct).toBe(v));
  it("names what it did not use, and says which percentile a limit is for", () => {
    expect(templateDraft("twelve thousand patients book visits").form.diagnostics.map((d) => d.message).join()).toContain("twelve thousand patients");
    expect(templateDraft("500 rps, p99 under 300ms").architecture.constraints).toMatchObject({ maxLatencyMs: 300, latencyStat: "p99" });
    expect(templateDraft("3.5k requests per second, peaks of 4x").form.diagnostics.filter((d) => d.severity !== "info")).toEqual([]);
  });
  const types = (t: string) => templateDraft(t).architecture.nodes.map((n) => n.type).sort();
  it("uses the parts named and leaves out the ones refused", () => {
    expect(types("A shop API at 300 rps, no Redis allowed")).not.toContain("memory_cache");
    const s = types("300 rps, NoSQL storage and no load balancer, serverless only");
    expect(s).toContain("nosql_db"); expect(s).toContain("serverless"); expect(s).not.toContain("load_balancer"); expect(s).not.toContain("compute");
    expect(types("events through Kafka at 300 rps")).toContain("message_broker");
    expect(templateDraft("search with Elasticsearch, 100 rps").form.diagnostics.map((d) => d.code)).toContain("PART_NOT_USED");
  });
});

it("the Architect lets others in between candidates, and stops when asked", async () => {
  let turns = 0;
  await runArchitect(sampleW1(), { pause: async () => { turns++; } });
  expect(turns).toBeGreaterThan(5);
  const stop = new AbortController(); stop.abort();
  await expect(architect({ ...ctx, stopped: stop.signal }, sampleW1(), {})).rejects.toThrow("Stopped.");
});

it("every run an answer shows is its own list of changes, replayed", async () => {
  const base = clinic(), r = await advisor(ctx, base, "Should we move the Appointment DB to NoSQL for a 3x surge?");
  for (const x of r.runs) {
    let a = base;
    for (const id of x.mutations) { const m = parseMutationId(id)!; expect(mutationId(m)).toBe(id); const ap = applyMutation(a, m); if (ap.ok) a = ap.arch; }
    expect(runEngine(a).monthlyCost.value).toBe(x.totalCost);
  }
});

describe("what breaks first", () => {
  it("names the part that gives way at the asked traffic, then the resize that copes", async () => {
    const r = await advisor(ctx, sampleW1(), "What breaks first if traffic triples?");
    expect(r.grounding?.ok).toBe(true);
    expect(r.rendered).toMatch(/^At 3× normal traffic, Booking API and Bookings database give way together, each at 240\.00% of its capacity/);
    expect(r.rendered).toContain("The current design, not resized");
    expect(r.rendered).toContain("sized for the 3× surge");
  });
  it("says so when nothing breaks at today's traffic", async () => {
    const r = await advisor(ctx, sampleW1(), "What breaks first?");
    expect(r.rendered).toMatch(/^At today's traffic, nothing breaks\. The busiest component/);
  });
});

describe("amounts in words that no figure backs", () => {
  const { gate, arch } = gateExample();
  it.each(["The API runs at full capacity.", "The bill is six figures.", "It costs next to nothing.", "Costs under a grand a month.", "It costs ３２２ dollars."])("blocks %s", (t) => expect(checkGate(t, gate, arch).ok).toBe(false));
  it.each(["It does not scale to zero.", "Split the load between both.", "The first option is simpler than the second."])("allows %s", (t) => expect(checkGate(t, gate, arch).violations).toEqual([]));
});
