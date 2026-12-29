// What a newcomer sees first: every example works, survives losing a copy, and is priced as AWS would charge.
import { describe, expect, it } from "vitest";
import { costBasis, costBasisText, plainDate } from "@systemcraft/knowledge";
import { EXAMPLES, SAMPLES, bookingExample, clone, runEngine, templateDraft } from "../src";

describe("examples", () => {
  for (const x of EXAMPLES) it(`${x.label}: passes at real AWS charges, with one copy lost, inside its budget`, () => {
    const a = x.build(), r = runEngine(a);
    expect(a.profile).toBe("production"); expect(r.verdict).toBe("FEASIBLE"); expect(r.reliability.resilient).toBe(true);
    expect(r.monthlyCost.value).toBeLessThanOrEqual(a.constraints.budgetMonthlyUSD!);
    expect(r.issues.filter((i) => i.severity === "error" || i.code === "COST_INCOMPLETE")).toEqual([]);
    expect(a.id).not.toBe(SAMPLES.find((s) => s.build().id === a.id)?.build().id);
  });
  it("the fixtures keep the price chart", () => expect(SAMPLES.every((s) => s.build().profile === "standard")).toBe(true));
  it("a draft uses real AWS charges", () => expect(templateDraft("A shop with 200 requests a second").architecture.profile).toBe("production"));
});

describe("a part drawn as something smaller than it is", () => {
  const with_ = (actual: object) => { const a = clone(bookingExample()); Object.assign(a.nodes.find((n) => n.id === "db1")!, { actual }); return a; };
  const codes = (a: ReturnType<typeof bookingExample>) => runEngine(a).issues.filter((i) => i.code === "COST_INCOMPLETE").map((i) => i.message);
  const as = { instanceSize: "sql.medium", replicas: 1 };
  it("is reported, by size and by copies", () => {
    expect(codes(with_({ size: "db.r7g.16xlarge", as }))[0]).toContain("runs on db.r7g.16xlarge, which has no price here");
    expect(codes(with_({ copies: 30, as }))[0]).toContain("runs 30 replicas, of which only 1 is counted");
  });
  it("only while it is drawn that way, and never for a value that is not a size", () => {
    const a = with_({ size: "db.r7g.16xlarge", as }); a.nodes.find((n) => n.id === "db1")!.tier.instanceSize = "sql.large"; expect(codes(a)).toEqual([]);
    for (const bad of [null, 3, "x", { size: "a\nb", as }, { size: "m", as: 4 }, { copies: Number.NaN, as }]) expect(codes(with_(bad as object))).toEqual([]);
  });
  it("changes the run, so an old result is not taken for it", () => expect(runEngine(with_({ size: "db.r7g.16xlarge", as })).runHash).not.toBe(runEngine(bookingExample()).runHash));
});

describe("what stands beside a cost", () => {
  it("says it is an estimate, from when, and what is left out", () => {
    const t = costBasisText(costBasis("production"));
    for (const s of ["Estimate, not a quote", plainDate(costBasis("production").checkedOn), "log storage", "taxes", "support plans"]) expect(t).toContain(s);
    expect(costBasis("standard").excluded).toContain("logs"); expect(costBasis("production", false).excluded).toContain("data sent to the internet");
  });
  it("no text claims to count everything", () => expect(costBasisText(costBasis("production"))).not.toMatch(/every (AWS )?charge/i));
});
