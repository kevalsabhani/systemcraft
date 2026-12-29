// The Advisor's decisions (template mode, no key, no credits):
// limits respected when sizing, scale up vs out, migration effort, the cheapest-fix pointer, the draft hand-off to the
// Architect, the Architect naming the Sizer's resizing, honest labels, and spelled-out quantities blocked by the gate.
import { describe, it, expect, beforeAll } from "vitest";
import { sampleW1, surge } from "@systemcraft/engine";
import { checkGate } from "../src/grounding";

beforeAll(() => { delete process.env.ANTHROPIC_API_KEY; });
const traces = { kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } };
const ctx = (s: string) => ({ session: s, traces });

describe("Advisor sizing respects the stated limits", () => {
  it("a 3x surge with a $450 budget and a 200 ms limit: the sized option passes both", async () => {
    const { advisor } = await import("../src/ai");
    const a = { ...sampleW1(), constraints: { budgetMonthlyUSD: 450, maxLatencyMs: 200 } };
    const r = await advisor(ctx("limits-session-1"), a, "Should we queue the writes for a 3x surge?");
    expect(r.grounding.ok).toBe(true);
    const rec = r.runs.find((x) => x.alias === r.report!.recommended)!;
    expect(rec.verdict).toBe("FEASIBLE");
    expect(rec.totalCost!).toBeLessThanOrEqual(450);
    expect(rec.worstLatency!).toBeLessThanOrEqual(200);
  });

  it("when no option can pass by resizing, the answer points to the Architect", async () => {
    const { advisor } = await import("../src/ai");
    const a = { ...sampleW1(), constraints: { budgetMonthlyUSD: 500, maxLatencyMs: null } };
    const r = await advisor(ctx("limits-session-2"), a, "Should we queue the writes for a 5x surge?");
    expect(r.grounding.ok).toBe(true);
    expect(r.rendered).toMatch(/run the Architect \(Optimize, then Find the lowest-cost design\)/);
  });
});

describe("Scale up or out, and migration effort", () => {
  it("bigger machines vs more copies under a 3x surge: both sized, compared, explained", async () => {
    const { advisor } = await import("../src/ai");
    const r = await advisor(ctx("scale-session-1"), sampleW1(), "Bigger machine or more machines for a 3x surge?");
    expect(r.grounding.ok).toBe(true);
    const labels = r.runs.map((x) => x.label);
    expect(labels).toContain("Larger instances");
    expect(labels).toContain("More replicas");
    expect(r.runs.filter((x) => x.label === "Larger instances" || x.label === "More replicas").every((x) => x.verdict === "FEASIBLE")).toBe(true);
    expect(r.rendered).toMatch(/survive losing one/);
    expect(r.rendered).toMatch(/cannot take more replicas far enough/); // the write-bound database
  });

  it("a datastore swap names the data migration it needs", async () => {
    const { advisor } = await import("../src/ai");
    const r = await advisor(ctx("migrate-session-1"), sampleW1(), "Should we move the database to NoSQL for a 3× surge?");
    expect(r.grounding.ok).toBe(true);
    expect(r.rendered).toMatch(/migration: the stored data must be exported, transformed, backfilled and cut over/);
  });
});

describe("Draft respects the stated limits and hands off to the Architect", () => {
  it("the flash-sale requirement: sizing alone fails, the Architect's design passes, and the rationale says so", async () => {
    const { draft } = await import("../src/ai");
    const r = await draft(ctx("draft-session-1"), "Flash-sale checkout, 2,000 RPS normally, 10× peaks, $5,000/month");
    expect(r.result.verdict).toBe("FEASIBLE");
    expect(r.result.profile).toBe("production");
    expect(r.result.monthlyCost.value).toBe(4402.78);
    expect(r.handoff?.verdict).toBe("FEASIBLE");
    expect(r.rationale).toMatch(/Sizing alone could not meet the stated limits/);
    expect(r.rationale).not.toMatch(/Every size was chosen by the Sizer/);
  });

  it("a stated latency limit is met by the sizing (250 ms and 40 ms)", async () => {
    const { draft } = await import("../src/ai");
    for (const [q, limit] of [["A booking API with 1,200 requests per second, 85% reads, 5x spikes, $4,000 per month, 250 ms latency, 3 KB payloads", 250], ["An API at 400 rps, 90% reads, under 40 ms, $1,000 a month", 40]] as const) {
      const r = await draft(ctx("draft-session-2"), q);
      expect(r.result.verdict).toBe("FEASIBLE");
      expect(r.result.latency.mean.value!).toBeLessThanOrEqual(limit);
      expect(r.rationale).toMatch(/within the stated limits/);
    }
  });
});

describe("Architect explanation and label", () => {
  it("names the Sizer's resizing, and is labelled baseline without a model", async () => {
    const { architect } = await import("../src/ai");
    const r = await architect(ctx("arch-session-1"), surge(sampleW1(), 3), {});
    expect(r.label).toBe("baseline");
    expect(r.result.verdict).toBe("FEASIBLE");
    expect(r.rendered).toMatch(/Resized by the Sizer: .*×\d+ → .*×\d+/);
  });
});

describe("Spelled-out quantities are blocked; plain prose is not", () => {
  const g = { handles: {}, nodes: new Map(), runs: new Map() };
  it("blocks quantities written as words", () => {
    for (const s of ["It takes fifty milliseconds.", "It costs three times as much.", "Use sixteen replicas.", "That saves a third of the bill.", "Costs rise sevenfold.", "Writes quintuple.", "About four grand a month.", "Roughly ninety of them.", "two thirds of reads hit the cache", "two API servers are enough"]) {
      expect(checkGate(s, g).ok, s).toBe(false);
    }
  });
  it("keeps ordinary prose", () => {
    for (const s of ["It ties the design to a single vendor.", "The first option is cheaper.", "Compare the two options.", "A third option adds a queue.", "Both options pass every check."]) {
      expect(checkGate(s, g).ok, s).toBe(true);
    }
  });
});
