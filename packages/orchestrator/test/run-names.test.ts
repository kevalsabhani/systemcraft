// A resized copy labelled "The current design", questions left unanswered in silence,
// constraints dropped in silence, and quantity or verdict claims in words. No LLM key: template mode.
import { describe, it, expect, beforeAll } from "vitest";
import { flashSale, sampleW1, sampleDataPipeline, sampleSaas } from "@systemcraft/engine";
import { advisor, architect, checkExplanationChanges } from "../src/ai";
import { checkGate, type GateContext } from "../src/grounding";

beforeAll(() => { delete process.env.ANTHROPIC_API_KEY; });
const ctx = { session: "run-names-session", traces: { kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } } };
const failing = () => { const a = sampleW1(); a.workload.rps = 1600; a.constraints.budgetMonthlyUSD = 5000; return a; };
const QS = ["Should we move the database to NoSQL?", "Would a read replica help?", "Should the writes go through a queue?", "Should we add a cache?", "How can we make this cheaper?", "Would serverless be better?", "Bigger machine or more machines?", "Is this OK?", "Should we move the database to NoSQL for a 4x surge?", "How can we make a 3x surge cheaper?"];

describe("a run is named for what it is", () => {
  for (const [name, build] of [["passing W1", sampleW1], ["failing W1", failing], ["pipeline", sampleDataPipeline], ["saas", sampleSaas]] as const)
    it.each(QS)(`${name}: %s`, async (q) => {
      const r = await advisor(ctx, build(), q);
      expect(r.grounding.ok).toBe(true);
      const base = r.runs.find((x) => x.alias === "base")!;
      for (const x of r.runs) {
        if (x.label === "The current design") expect([x.mutations.length, x.totalCost, x.verdict]).toEqual([0, base.totalCost, base.verdict]);
        if (x.mutations.some((m) => /^set_(tier|replicas)/.test(m))) expect(x.label).toMatch(/resized|sized for|instances?|replicas|same components|cheapest sizes|mix/i);
      }
    });
  it("shows the failing design as failing, with its resized copy beside it", async () => {
    const r = await advisor(ctx, failing(), QS[0]);
    expect(r.rendered).toContain("**The current design**: INFEASIBLE, $322.15");
    expect(r.rendered).toContain("**The same components, at the cheapest sizes**: FEASIBLE, $469.42");
    expect(r.rendered).toContain("**The current design** cannot carry the load");
    expect(r.report!.recommended).not.toBe("base");
  });
});

it("a question the template cannot answer is said to be unanswered; a status question is not", async () => {
  expect((await advisor(ctx, sampleW1(), "Should we go multi-region?")).rendered).toContain("was not answered");
  expect((await advisor(ctx, sampleW1(), "Where is the bottleneck?")).rendered).toMatch(/^The current design .*busiest component is Booking API, at 80\.00%/);
});

describe("Architect", () => {
  const peaked = () => { const a = sampleW1(); a.workload.peakMultiplier = 10; a.constraints.maxLatencyMs = 200; return a; };
  it("states what a swap gives up", async () => expect((await architect(ctx, flashSale(), {})).rendered).toMatch(/Trade-offs:[\s\S]*gives up strong consistency[\s\S]*migration/));
  it.each([[{ kind: "nope", node: "db1" }, "unknown constraint"], [{ kind: "keep_component", node: "ghost" }, "not in the design"]])("refuses %j", async (c, msg) => {
    await expect(architect(ctx, peaked(), { constraints: [c] as never })).rejects.toThrow(msg);
  });
  it("catches a rejected change in other words, not one that was only considered", () => {
    const check = (s: string, accepted: string[] = []) => checkExplanationChanges(s, new Set(accepted), []).ok;
    expect(check("The Architect added a cache in front of the store.")).toBe(false);
    expect(check("It moved the store to NoSQL.")).toBe(false);
    expect(check("Adding a queue was considered and rejected.")).toBe(true);
    expect(check("It added a cache ({{m1}}).", ["m1"])).toBe(true);
  });
});

describe("the gate", () => {
  const gate = (v?: string): GateContext => ({ handles: {}, nodes: new Map(), runs: new Map(v ? [["base", v]] : []) }) as never;
  it.each(["one dollar more", "It takes one second", "You need seven", "an order of magnitude", "sub-second latency", "single-digit growth"])("blocks %s", (s) => expect(checkGate(s, gate()).ok).toBe(false));
  it.each(["There is one database, and another cache would not help, because", "either of the two.", "a second option"])("allows %s", (s) => expect(checkGate(s, gate()).ok).toBe(true));
  const cited = { handles: { f1: { kind: "figure", text: "$322.15" } }, nodes: new Map([["db1", "DB"]]), runs: new Map() } as never;
  it.each(["{{f1}}k", "-{{f1}}", "costs −{{f1}} less", "{{f1}}9", "x{{f1}}", "it quadruples", "an order-of-magnitude gain", "costs a grand"])("blocks %s", (s) => expect(checkGate(s, cited).ok).toBe(false));
  it.each(["{{f1}}", "({{f1}})", "costs {{f1}}, which", "cost - {{f1}} - is", "- {{f1}} is the total", "**{{f1}}**", "{{node:db1}}'s cost"])("allows %s", (s) => expect(checkGate(s, cited).ok).toBe(true));
  it("refuses a pass claim that no run supports", () => {
    expect(checkGate("It passes every check.", gate("INFEASIBLE")).ok).toBe(false);
    expect(checkGate("It passes every check.", gate("FEASIBLE")).ok).toBe(true);
    expect(checkGate("No option passes every check.", gate("INFEASIBLE")).ok).toBe(true);
  });
});
