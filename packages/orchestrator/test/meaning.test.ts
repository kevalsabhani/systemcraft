// The gate's meaning rules, the wider link and number rules, and the trace store's fallback.
import { describe, it, expect } from "vitest";
import { sampleW1, runArchitect } from "@systemcraft/engine";
import { checkGate, type GateContext } from "../src/grounding";
import { Workspace, advisor, architect, askedLevel, checkExplanationChanges, checkRationale } from "../src/ai";
import { withFallback, type TraceStore } from "../src/traces";

const usd = (run: string, text: string, value: number, figure = "total.cost") => ({ kind: "figure" as const, run, figure, value, unit: "usd_per_month", text });
const ctx = (over: Partial<GateContext> = {}): GateContext => ({
  handles: {
    f1: usd("a", "$100.00", 100), f2: usd("b", "$200.00", 200), f3: { kind: "figure", run: "a", figure: "path.worst.latency", value: 80, unit: "ms", text: "80.00 ms" },
    f4: usd("a", "$60.00", 60, "node.api1.cost"), f5: { kind: "figure", run: "a", figure: "node.db1.utilisation.sync", value: 80, unit: "percent", text: "80.00%" },
    cmp1: { kind: "comparison", run: "a→b", figure: "total.cost", value: 100, unit: "usd_per_month", text: "+$100.00" },
    cmp2: { kind: "comparison", run: "a→b", figure: "path.worst.latency", value: -20, unit: "ms", text: "−20.00 ms" },
  },
  nodes: new Map([["api1", "API"], ["db1", "Database"]]), runs: new Map([["a", "FEASIBLE"], ["b", "FEASIBLE"]]),
  runInfo: new Map([["a", { label: "Keep the design", cost: 100, failed: [] }], ["b", { label: "Swap to NoSQL", cost: 200, failed: [] }]]), ...over,
});
const rules = (s: string, c = ctx()) => checkGate(s, c).violations.map((v) => v.rule);

describe("what a sentence says about its figure", () => {
  it.each(["The latency is {{f1}}.", "It costs {{f3}}.", "It costs {{f1}} a day.", "It costs {{f1}} per request.", "It saves {{cmp1}} on the bill.", "The bill falls by {{cmp1}}.", "It is {{cmp1}} cheaper.", "It adds {{cmp2}}.",
    "{{node:db1}} costs {{f4}}.", "**Swap to NoSQL** costs {{f1}}.", "Run b costs {{f1}}.", "Swap to NoSQL is the cheapest."])("refuses: %s", (s) => expect(rules(s)).toEqual(["MEANING"]));
  it.each(["The latency is {{f3}}.", "It costs {{f1}} a month.", "The bill rises by {{cmp1}}.", "It cuts the worst path by {{cmp2}}.", "It does not cut the bill: that rises by {{cmp1}}.", "It saves time ({{cmp2}}) and adds {{cmp1}} to the bill.",
    "{{node:api1}} costs {{f4}}.", "{{node:db1}} runs at {{f5}}.", "**Swap to NoSQL** costs {{f2}}.", "**Keep the design** is the cheapest.", "The total cost changes by {{cmp1}} and the worst path by {{cmp2}}.", "It costs {{f1}} in total, and its worst path takes {{f3}}."])("allows: %s", (s) => expect(rules(s)).toEqual([]));
});

describe("a claim to pass that no design shown supports", () => {
  const failing = (failed: string[]) => ctx({ runs: new Map([["a", "INFEASIBLE"]]), runInfo: new Map([["a", { label: "Keep the design", cost: 100, failed }]]) });
  it.each([["It copes with the surge.", ["capacity"]], ["It is safe to ship.", ["budget"]], ["It stays under budget.", ["budget"]], ["It is within the latency limit.", ["latency"]]])("refuses: %s", (s, f) => expect(rules(s, failing(f))).toEqual(["MEANING"]));
  it.each([["It stays under budget.", ["latency"]], ["It never stays under budget.", ["budget"]], ["Nothing copes with the surge.", ["capacity"]]])("allows: %s", (s, f) => expect(rules(s, failing(f))).toEqual([]));
});

describe("links and numbers under other names", () => {
  it.each(["See bit.ly.", "Go to account-check.tech/reset now.", "evil.eu", "example.gov", "mailto:bob", "Visit EVIL.EU"])("refuses the link: %s", (s) => expect(rules(s)).toContain("LINK"));
  it.each(["Use sql.small for it.", "A Node.js service.", "It fits.The queue helps.", "Set total.cost aside.", "e.g. a queue, i.e. a buffer."])("allows: %s", (s) => expect(rules(s)).toEqual([]));
  it.each(["five-nines uptime", "a two-second wait", "a six-figure bill", "three-replica", "since MMXXIV", "zwei Server", "trois serveurs", "三台服务器", "It costs minus {{f1}}."])("refuses the number: %s", (s) => expect(checkGate(s, ctx()).ok).toBe(false));
  it.each(["a two-tier layout", "a three-way trade", "MIDI", "CDN and DLQ", "one-way traffic"])("allows: %s", (s) => expect(rules(s)).toEqual([]));
});

describe("changes nobody made", () => {
  const ok = (s: string, accepted: string[] = []) => checkExplanationChanges(s, new Set(accepted), []).ok;
  it.each(["The database was replaced by a wide-column store.", "Data is mirrored in a second region.", "It introduced a read tier.", "The store was sharded.", "It enables a cache for reads."])("refuses: %s", (s) => expect(ok(s)).toBe(false));
  it.each([["The database was replaced through {{m1}}.", ["m1"]], ["No part was moved.", []], ["A queue could be added later.", []], ["The added cost is small.", []], ["Its sizes were raised by the Sizer.", []]])("allows: %s", (s, a) => expect(ok(s, a as string[])).toBe(true));
  it("a draft's rationale speaks only of the parts it has", () => {
    const t = { nodes: [{ key: "api", type: "compute" }, { key: "db", type: "relational_db" }], edges: [] };
    expect(checkRationale("The service calls a relational store.", t)).toEqual([]);
    expect(checkRationale("The store is mirrored in another region, with a cache.", t).length).toBeGreaterThan(0);
  });
});

describe("the Advisor without the model", () => {
  const traces: TraceStore = { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] };
  const ask = async (q: string, a = sampleW1()) => (await advisor({ session: "meaning-test", traces }, a, q));
  it.each([["What if traffic doubles?", 2], ["a five times surge", 5], ["fivefold load", 5], ["what if users triple", 3], ["4x surge", 4], ["double the cost of this", null], ["is this ok?", null]])("%s → %s", (q, k) => expect(askedLevel(q)).toBe(k));
  it("compares every option a question names", async () => {
    const r = await ask("Should we use NoSQL or read replicas for a 3x surge?");
    expect(r.report!.options.length).toBe(3);
    expect(r.rendered).toMatch(/NoSQL[\s\S]*Read replicas/);
  });
  it("says what a recommended resize changes, and what it costs if the extra capacity stays all month", async () => {
    const r = await ask("Is this fine at a 3x surge?");
    expect(r.rendered).toMatch(/Its sizes: .*/);
    expect(r.rendered).toMatch(/kept all month, the total is \$/);
  });
  it("an overloaded path has no time to quote", async () => {
    const a = sampleW1(); a.workload.rps = 9000;
    expect((await ask("Is this ok?", a)).rendered).toContain("its worst path is overloaded");
  });
  it("bigger or more: a design that is only too slow is resized to be faster", async () => {
    const a = sampleW1(); a.constraints.maxLatencyMs = 90;
    const r = await ask("bigger machines or more machines?", a);
    expect(r.report!.recommended).not.toBeNull();
  });
});

it("the model's handles in a plan's reason name the changes it was shown", async () => {
  const ws = new Workspace(sampleW1());
  let legal: { id: string; description: string }[] = [];
  await runArchitect(sampleW1(), { proposer: async (p) => { legal = p.legal; return null; } });
  ws.numberChanges(legal);
  legal.slice(0, 30).forEach((l, i) => expect(ws.handles[`m${i + 1}`].text).toBe(l.description));
});

it("a trace store that fails while running does not fail the answer", async () => {
  const down = async () => { throw new Error("connection refused"); };
  const logged: string[] = [];
  const s = withFallback({ kind: "postgres", append: down, recent: down, byAiRun: down }, (m) => logged.push(m));
  const r = await architect({ session: "meaning-test", traces: s }, sampleW1(), {});
  expect(r.result.verdict).toBe("FEASIBLE");
  expect((await s.byAiRun(r.aiRunId)).length).toBeGreaterThan(2);
  expect(logged.length).toBe(1);
});
