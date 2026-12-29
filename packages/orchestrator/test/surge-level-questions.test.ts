// A 4× question answered at 3×, a replica option stacked on an enlarged database,
// quantities that slipped past the gate, and draft phrasings that were not read. No LLM key: template mode.
import { describe, it, expect, beforeAll } from "vitest";
import { sampleW1 } from "@systemcraft/engine";
import { advisor, advisorTools, architect, askedLevel, draft } from "../src/ai";
import { checkGate, type GateContext } from "../src/grounding";

beforeAll(() => { delete process.env.ANTHROPIC_API_KEY; });
const ctx = { session: "surge-level-questions", traces: { kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } } };

describe("the surge level a question asks for", () => {
  it("is read by code, whatever the number", () => {
    expect(["4x surge", "2.5× traffic", "6 times the load", "7-fold", "no number here", "0x", "5000x", "db1 x"].map(askedLevel)).toEqual([4, 2.5, 6, 7, null, null, null, null]);
  });
  it("is what the template answers at, and says", async () => {
    const r = await advisor(ctx, sampleW1(), "Bigger machine or more machines for a 4x surge?");
    expect(r.grounding.ok).toBe(true);
    expect(r.rendered).toContain("at a 4× surge");
    for (const run of r.runs.filter((x) => x.alias !== "base")) expect(run.mutations).toContain("set_workload:peakMultiplier:4");
  });
  it("is offered to the model by name, next to the usual levels", () => {
    const tools = advisorTools(null as never, null as never, { calls: 0 }, "What about a 4x surge?");
    expect(JSON.stringify(tools[0].input_schema)).toContain('["surge_1x","surge_3x","surge_4x","surge_5x","surge_10x"]');
  });
});

it("a read replica is priced at its own cheapest size, not on top of a database enlarged for the surge", async () => {
  const r = await advisor(ctx, sampleW1(), "Would a read replica help at a 4× surge?");
  // worked by hand: sql_medium ×2 costs $11.27 more than the resized design, not $134.64
  expect(r.rendered).toContain("+$11.27");
});

describe("quantities in other words", () => {
  const gate: GateContext = { handles: {}, nodes: new Map(), runs: new Map() } as never;
  it.each(["Two-thirds of it", "Three-quarters", "Nine-tenths", "XII", "VIII servers", "a pair of databases", "a score of nodes", "a brace of queues"])("blocks %s", (s) => expect(checkGate(s, gate).ok).toBe(false));
  it.each(["CI and CD", "the DB", "I would keep it", "a third option", "the two options"])("allows %s", (s) => expect(checkGate(s, gate).ok).toBe(true));
});

describe("draft", () => {
  it('reads "900 USD per month" and "5 times normal"', async () => {
    const d = await draft(ctx, "Ticketing: 3,500 RPS, 70% reads, 5 times normal on sale day, 900 USD per month");
    const stated = Object.fromEntries(d.form.filter((f) => !f.assumed).map((f) => [f.field, f.value]));
    expect(stated).toMatchObject({ rps: 3500, readPct: 70, peakMultiplier: 5, budget: 900 });
  });
  it("shows the closest design that carries the load when none meets the limits, and says so", async () => {
    const d = await draft(ctx, "Ticketing: 3,500 RPS, 70% reads, 5 times normal on sale day, 900 USD per month, 150 ms");
    expect(d.result!.checks.find((c) => c.id === "capacity")!.passed).toBe(true);
    expect(d.rationale).toContain("closest design the Architect sized");
    expect(d.rationale).not.toContain("sized for capacity only");
  });
});

it("an INFEASIBLE latency result names the slowest part and both figures", async () => {
  const w = sampleW1(); w.constraints.maxLatencyMs = 20;
  const { result } = await architect(ctx, w, {});
  expect(result.explanation).toContain("127.09 ms against the 20 ms limit");
  expect(result.explanation).toContain("Booking API (api1) at 100 ms");
});
