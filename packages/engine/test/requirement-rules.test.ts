// Rules read from the requirement, a cache hit ratio in the text, limits on inputs.
import { describe, it, expect } from "vitest";
import { clone, flashSale, isCheaper, parseRequirement, readRules, runArchitect, runEngine, sampleW1 } from "../src/index";

describe("rules read from the requirement", () => {
  const kinds = (text: string) => readRules(sampleW1(), text).constraints.map((c) => `${c.kind}:${c.node}`);
  it("reads strong consistency for the part the sentence names, with its words", () => {
    const r = readRules(sampleW1(), "Bookings must never be double-sold.");
    expect(r.constraints).toMatchObject([{ kind: "require_strong_consistency", node: "db1", quote: "Bookings must never be double-sold." }]);
  });
  it("reads parts that must not be added", () => expect(readRules(sampleW1(), "No Kafka, please.").refuse).toContain("message_broker"));
  it("reads a part that must stay", () => expect(kinds("Keep PostgreSQL.")).toContain("keep_component:db1"));
  it("reads nothing where nothing is asked", () => expect(readRules(sampleW1(), "A site for booking rooms.")).toMatchObject({ constraints: [], refuse: [] }));
  it("the Architect says that a rule, not the budget, is what blocks it", async () => {
    const a = flashSale();
    const r = await runArchitect(a, { constraints: [{ kind: "require_strong_consistency", node: a.nodes.find((n) => n.type === "relational_db")!.id }] });
    expect(r.verdict).toBe("INFEASIBLE");
    expect(JSON.stringify(r)).toMatch(/[Bb]locked by a rule|strong consistency/);
  });
  it("a rule the person turned down is not applied", async () => {
    const a = sampleW1();
    const r = await runArchitect(a, { requirement: "Keep PostgreSQL.", skipRules: ["keep_component:db1"] }), kept = await runArchitect(a, { requirement: "Keep PostgreSQL." });
    expect([r.bestResult!.verdict, kept.bestResult!.verdict]).toEqual(["FEASIBLE", "FEASIBLE"]);
    expect(kept.explanation).toContain("Read from your requirement: keep Bookings database");
    expect(r.explanation).not.toContain("Read from your requirement");
  });
});

describe("a cache hit ratio in the requirement", () => {
  const hit = (t: string) => parseRequirement(t).find((x) => x.field === "cacheHitPct")?.quote;
  it.each([["1,000 rps, 80% read, 75% cache-hit, $1,500 a month", "75% cache-hit"], ["cache hit rate of 75% at 1,000 rps", "cache hit rate of 75%"], ["80% read / 75% hit", "75% hit"], ["75% of reads come from the cache", "75% of reads come from the cache"]])("%s", (t, q) => expect(hit(t)).toBe(q));
  it("does not take a share of reads for one", () => expect(hit("80% reads, 500 rps")).toBeUndefined());
});

describe("figures", () => {
  it("a saving of less than a cent is no saving", () => {
    expect([isCheaper(100, 100.004), isCheaper(99.99, 100), isCheaper(null, 100)]).toEqual([false, true, false]);
  });
  it("a limit too large to be meant is refused, not computed with", () => {
    const a = clone(sampleW1()); a.constraints.budgetMonthlyUSD = 1e12;
    expect(runEngine(a).verdict).toBe("INVALID");
  });
});
