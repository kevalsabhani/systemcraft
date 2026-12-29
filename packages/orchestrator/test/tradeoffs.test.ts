// Trade-off depth : answers weigh more than cost and latency. With no
// LLM key the Advisor answers from code; the same trade-offs reach the LLM through the compare tool.
import { describe, it, expect, beforeAll } from "vitest";
import { sampleW1 } from "@systemcraft/engine";

beforeAll(() => { delete process.env.ANTHROPIC_API_KEY; });
const traces = { kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } };

describe("Advisor trade-offs beyond cost and latency", () => {
  it("NoSQL for a 3× surge: consistency, schema, operations, lock-in, the limits, and headroom, all through the gate", async () => {
    const { advisor } = await import("../src/ai");
    const r = await advisor({ session: "tradeoff-session-1", traces }, sampleW1(), "Should we move the database to NoSQL for a 3× surge?");
    expect(r.label).toBe("template");
    expect(r.grounding.ok).toBe(true);
    for (const w of ["gives up strong consistency", "flexible one", "less day-to-day operations work", "more to one vendor", "within the budget"]) expect(r.rendered).toContain(w);
    expect(r.rendered).toMatch(/plan for headroom/);
  });

  it("queueing the writes: names what the added queue gives and costs", async () => {
    const { advisor } = await import("../src/ai");
    const r = await advisor({ session: "tradeoff-session-2", traces }, sampleW1(), "Should we queue the writes for a 5x surge?");
    expect(r.grounding.ok).toBe(true);
    expect(r.rendered).toMatch(/Adds .*\((?:Message Queue|Message Broker)\), so callers no longer wait/);
    expect(r.rendered).toContain("eventual consistency");
  });
});
