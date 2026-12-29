import { describe, expect, it, vi } from "vitest";
import { alike, confidence, modelVersion, runEngine, sampleW1 } from "../src";
import type { Architecture } from "@systemcraft/shared";

const part = (id: string, type: string, tier: string, replicas = 1, config = {}) => ({ id, type, label: id, tier: { instanceSize: tier, replicas }, config });
const link = (from: unknown, to: unknown, ratio = 1, traffic = "both") => ({ from, to, mode: "sync", traffic, ratio });
const design = (nodes: object[], edges: object[], workload = {}) => ({ ...sampleW1(), nodes, edges, workload: { rps: 200, readRatio: 0.8, avgPayloadKB: 4, peakMultiplier: 1, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null } }) as unknown as Architecture;
const codes = (a: Architecture) => runEngine(a).issues.map((i) => i.code);

describe("CDNs, traffic ratios and cost lines", () => {
  const cdn = (config = {}) => design([part("cdn", "cdn", "cdn", 1, config), part("api", "compute", "compute.small")], [link("cdn", "api")]);
  it("lets a CDN answer the share of reads it is set to", () => {
    // 200 × 80% reads × 10% + 40 writes = 56 of the 250 a small service answers
    const r = runEngine(cdn({ cacheHitRatio: 0.9 }));
    expect(r.figures["node.api.load"].value).toBe(56);
    expect(r.figures["node.cdn.hit_ratio"].value).toBe(90);
    expect(r.issues.map((i) => i.code)).not.toContain("HIT_RATIO_IGNORED");
  });
  it("passes every request through a CDN with no hit ratio, without a warning", () => {
    const r = runEngine(cdn());
    expect(r.figures["node.api.load"].value).toBe(200);
    expect(r.issues.map((i) => i.code)).not.toContain("MISSING_SETTING_DEFAULTED");
  });
  it("warns when a traffic ratio of 0 cuts off the parts behind it", () => {
    const at = (ratio: number) => runEngine(design([part("api", "compute", "compute.small"), part("db", "relational_db", "sql.small", 1, { storageGb: 10 })], [link("api", "db", ratio)]));
    expect(at(0).issues.find((i) => /_STOP_HERE$/.test(i.code))?.message).toMatch(/traffic ratio .* is 0/);
    expect(at(1).issues.map((i) => i.code).filter((c) => /_STOP_HERE$/.test(c))).toEqual([]);
  });
  it("says why a design with peaks can cost less than one without", () => {
    const parts = [part("api", "compute", "compute.small", 6)];
    expect(codes(design(parts, [], { peakMultiplier: 4, peakProvisioning: "during_peak" }))).toContain("FEWER_COPIES_BETWEEN_PEAKS");
    expect(codes(design(parts, []))).not.toContain("FEWER_COPIES_BETWEEN_PEAKS");
  });
  it("lists the data sent out among the cost lines, so that they add up to the total", () => {
    const r = runEngine({ ...sampleW1(), workload: { ...sampleW1().workload, includeTransferOut: true } });
    expect(r.costLines.map((l) => l.id)).toContain("system.data_out");
    expect(r.costLines.reduce((s, l) => s + (l.cost.value ?? 0), 0)).toBeCloseTo(r.monthlyCost.value!, 2);
  });
  it("answers a connection whose ends are not names with a message", () => {
    const r = runEngine(design([part("api", "compute", "compute.small")], [link(5, { a: 1 })]));
    expect(r.verdict).toBe("INVALID");
    expect(r.issues.map((i) => i.code)).toContain("INVALID_SETTING");
  });
  it("calls figures alike within a share of the largest", () => {
    expect(alike([100, 99.6], 0.005)).toBe(true);
    expect(alike([100, 99], 0.005)).toBe(false);
  });
});

describe("the run hash, which seeds the confidence draws", () => {
  /** the engine as it would be with other rows in the component list */
  const engineWith = async (change: (rows: any[]) => any[]) => {
    vi.resetModules();
    vi.doMock("@systemcraft/knowledge", async (original) => {
      const k = await original<typeof import("@systemcraft/knowledge")>(), rows = change(k.REGISTRY.map((t) => structuredClone(t)));
      return { ...k, REGISTRY: rows, getType: (id: string) => rows.find((t) => t.id === id) ?? k.getType(id) };
    });
    try { return await import("../src/index"); } finally { vi.doUnmock("@systemcraft/knowledge"); vi.resetModules(); }
  };
  it("stays the same when a component the design does not use is added, and changes with one it uses", async () => {
    const a = sampleW1(), used = a.nodes[1].type, now = runEngine(a);
    const added = await engineWith((rows) => [...rows, { ...rows[0], id: "graph_database", label: "Graph Database" }]);
    expect(added.modelVersion()).not.toBe(modelVersion());
    expect(added.runEngine(a).runHash).toBe(now.runHash);
    expect(added.confidence(a)).toEqual(confidence(a));
    const changed = await engineWith((rows) => rows.map((t) => (t.id === used ? { ...t, label: `${t.label} 2` } : t)));
    expect(changed.runEngine(a).runHash).not.toBe(now.runHash);
  });
});
