// Reviewing a running system, and designing to a budget. Expected values follow from the prices and thresholds by hand.
import { describe, expect, it } from "vitest";
import { REVIEW } from "@systemcraft/knowledge";
import type { Architecture } from "@systemcraft/shared";
import { applyFix, planBudget, reviewDesign, runEngine, sampleSaas, sampleW1, statOf, SAMPLES } from "../src/index";

const flat = (v: number) => ({ avg: v, p99: v, max: v });
const production = (a: Architecture): Architecture => ({ ...a, profile: "production" });
const level = (p: Awaited<ReturnType<typeof planBudget>>, id: string) => p.levels.find((l) => l.id === id)!;

describe("reviewing a running system", () => {
  it("sets the design to what was measured", () => {
    const r = reviewDesign(sampleW1(), { lb1: { rps: { avg: 400, p99: 600, max: 700 } }, api1: { cpu: flat(35) } });
    expect(r.architecture.workload).toMatchObject({ rps: 400, peakMultiplier: 1.5 });
    expect(r.architecture.profile).toBe("production");
    expect(r.result.nodes.find((n) => n.nodeId === "api1")!.utilisation!.value).toBeCloseTo(35, 0);
  });
  it("follows the measured CPU: the same part is overloaded or oversized", () => {
    const of = (cpu: number) => reviewDesign(sampleW1(), { api1: { cpu: flat(cpu) } }).findings.filter((f) => f.nodeIds[0] === "api1" && /^(over)/.test(f.id));
    const busy = of(95), quiet = of(8);
    expect(busy).toHaveLength(1); expect(busy[0]).toMatchObject({ id: "overloaded:api1", severity: "high", basis: "measured" });
    expect(quiet).toHaveLength(1); expect(quiet[0]).toMatchObject({ id: "oversized:api1", basis: "measured" });
    expect(quiet[0].effect!.costDelta).toBeLessThan(0);
    // it had spare copies, so the smaller size keeps at least two
    expect(applyFix(reviewDesign(sampleW1(), { api1: { cpu: flat(8) } }).architecture, quiet[0].fix!)!.nodes.find((n) => n.id === "api1")!.tier.replicas).toBeGreaterThanOrEqual(2);
  });
  it("still finds the oversized part when another one is overloaded and has no spare", () => {
    const a = production(sampleW1()), db = a.nodes.find((n) => n.id === "db1")!; db.config.multiAZ = false; db.tier.replicas = 1;
    const ids = reviewDesign(a, { api1: { cpu: flat(8) }, db1: { cpu: flat(97) } }).findings.map((f) => f.id);
    for (const id of ["oversized:api1", "overloaded:db1", "single:db1"]) expect(ids).toContain(id);
  });
  it("never calls a smaller size safe when nothing was measured", () => {
    const a = production(sampleW1()); a.workload.rps = 20; a.nodes.find((n) => n.id === "api1")!.tier.replicas = 100;
    const r = reviewDesign(a), f = r.findings.find((x) => x.id === "oversized:api1")!;
    expect(f).toMatchObject({ severity: "low", basis: "calculated" }); expect(f.title).toContain("may be larger"); expect(f.evidence).toContain("Neither the traffic nor its CPU was measured");
    expect(r.together?.applied ?? []).not.toContain("oversized:api1");
    expect(r.together?.architecture.nodes.find((n) => n.id === "api1")!.tier.replicas ?? 100).toBe(100);
    // nor is a year paid for in advance for a size nobody has checked
    expect(r.findings.find((x) => x.id === "commitment")?.nodeIds ?? []).not.toContain("api1");
    const known = reviewDesign(a, { api1: { cpu: flat(2) } });
    expect(known.findings.find((x) => x.id === "oversized:api1")).toMatchObject({ basis: "measured" }); expect(known.together!.applied).toContain("oversized:api1");
  });
  it("does not shrink a part that is short of memory", () => {
    const r = reviewDesign(sampleW1(), { api1: { cpu: flat(8), memory: flat(85) } });
    expect(r.findings.map((f) => f.id)).toContain("memory:api1"); expect(r.findings.map((f) => f.id)).not.toContain("oversized:api1");
  });
  it("names a single copy, and Multi-AZ as its fix", () => {
    const a = production(sampleW1()); a.nodes.find((n) => n.id === "db1")!.config.multiAZ = false;
    const f = reviewDesign(a).findings.find((x) => x.id === "single:db1")!;
    expect(f).toMatchObject({ severity: "high", area: "reliability", fix: { mutations: [{ kind: "set_setting", key: "multiAZ", value: true }] } });
    expect(f.effect!.costDelta).toBeGreaterThan(0); expect(f.effect!.availability).toBeGreaterThan(reviewDesign(a).result.reliability.availability.value!);
  });
  it("calls a part idle only when it was measured to be", () => {
    expect(reviewDesign(sampleW1(), { cache1: { cpu: flat(0.4) } }).findings.map((f) => f.id)).toContain("idle:cache1");
    expect(reviewDesign(sampleW1()).findings.some((f) => f.rule === "idle")).toBe(false);
  });
  it("each effect is the engine's own difference, and every finding cites a page", () => {
    for (const s of SAMPLES) {
      const r = reviewDesign(s.build());
      for (const f of r.findings) {
        expect(f.source.url).toMatch(/^https:\/\/(docs\.)?aws\.amazon\.com\//);
        if (f.fix) expect(f.effect!.cost).toBe(runEngine(applyFix(r.architecture, f.fix)!).monthlyCost.value);
      }
    }
  });
  it("the fixes together never fail more checks, and removing a part is left to the person", () => {
    for (const s of SAMPLES) {
      const r = reviewDesign(s.build(), {}), failed = (x: typeof r.result) => x.checks.filter((c) => !c.passed).length;
      if (r.together) { expect(failed(r.together.result)).toBeLessThanOrEqual(failed(r.result)); expect(r.together.applied.some((id) => id.startsWith("idle"))).toBe(false); }
    }
  });
  it("gives the same review twice, leaves its input alone, and explains an invalid design", () => {
    const a = sampleSaas(), before = JSON.stringify(a);
    expect(JSON.stringify(reviewDesign(a))).toBe(JSON.stringify(reviewDesign(a))); expect(JSON.stringify(a)).toBe(before);
    const bad = sampleW1(); bad.nodes[0].type = "nope";
    expect(reviewDesign(bad)).toMatchObject({ findings: [], together: null }); expect(reviewDesign(bad).notes[0]).toContain("unknown component type");
  });
  it("sums up a series", () => { expect(statOf([])).toBeUndefined(); expect(statOf([3, 1, 2])).toEqual({ avg: 2, p99: 3, max: 3 }); expect(REVIEW.busyCpuPct).toBe(80); });
});

describe("designing to a fixed budget", () => {
  it("recommends the safest level that fits, and costs rise with safety", async () => {
    const p = await planBudget(production(sampleW1()), 5000);
    expect(p.recommended).toBe("roomy");
    expect(level(p, "lean").cost!).toBeLessThan(level(p, "safe").cost!); expect(level(p, "safe").cost!).toBeLessThanOrEqual(level(p, "roomy").cost!);
    expect(level(p, "lean").downMinutes!).toBeGreaterThan(level(p, "safe").downMinutes!);
    expect(p.capacity!.times).toBeGreaterThan(1);
    const best = level(p, "roomy");
    expect(best.result!.verdict).toBe("FEASIBLE"); expect(best.architecture!.workload).toEqual(sampleW1().workload);
    expect(best.architecture!.constraints).toMatchObject({ budgetMonthlyUSD: 5000, requireN1: true });
  });
  it("the safe level really survives losing a copy", async () => {
    const p = await planBudget(production(sampleW1()), 5000);
    expect(runEngine(level(p, "safe").architecture!).reliability).toMatchObject({ resilient: true, spofNodeIds: [] });
  });
  it("steps down as the money does", async () => {
    const [lean, safe] = await planBudget(production(sampleW1()), 5000).then((p) => [level(p, "lean").cost!, level(p, "safe").cost!]);
    expect((await planBudget(production(sampleW1()), safe)).recommended).toBe("safe");
    expect((await planBudget(production(sampleW1()), lean)).recommended).not.toBeNull();
  });
  it("when nothing fits, says how much traffic does and what each cut saves", async () => {
    const p = await planBudget(production(sampleW1()), 600);
    expect(p.recommended).toBeNull(); expect(p.capacity!.times).toBeLessThan(1); expect(p.capacity!.limitedBy).toBe("budget");
    const logs = p.giveUps.find((g) => g.id === "logs")!;
    expect(logs.saving).toBe(328.5); // 1,000 rps × 2.628 M s × 0.5 KB = 1,314 GB × $0.50, halved
    expect(p.giveUps.map((g) => g.saving)).toEqual([...p.giveUps.map((g) => g.saving)].sort((a, b) => b - a));
  });
  it("a budget below the always-on parts is said to be so", async () => {
    const p = await planBudget(production(sampleW1()), 50);
    expect(p.recommended).toBeNull(); expect(p.capacity).toBeNull(); expect(p.floorCost!).toBeGreaterThan(50);
  });
  it("keeps the component types unless told otherwise", async () => {
    const types = (a: Architecture) => new Set(a.nodes.map((n) => n.type)), was = types(sampleSaas());
    for (const l of (await planBudget(production(sampleSaas()), 5000)).levels) for (const n of sampleSaas().nodes) expect(l.architecture!.nodes.find((x) => x.id === n.id)!.type).toBe(n.type);
    expect(was.size).toBeGreaterThan(0);
  });
});
