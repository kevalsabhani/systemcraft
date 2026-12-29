// Property tests (fast-check, 200 runs each, fixed seed 20261217) plus determinism checks.
import { describe, it, expect } from "vitest";
import fc from "fast-check";
import type { Architecture, ArchNode, ArchEdge } from "@systemcraft/shared";
import { REGISTRY, CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";
import { runEngine, computeRunHash, clone, SAMPLES, surgeScenario, sampleW1 } from "../src/index";

const SEED = 20261217;
const RUNS = 200;
const CORE = REGISTRY.filter((t) => t.core);
const META = { priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION } as const;

/** Valid designs only: 2 to 8 nodes of the core types, edges from an earlier node to a later one, node 0 an entry point. */
const designArb: fc.Arbitrary<Architecture> = fc.record({
  n: fc.integer({ min: 2, max: 8 }),
  types: fc.array(fc.integer({ min: 0, max: CORE.length - 1 }), { minLength: 8, maxLength: 8 }),
  tiers: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 8, maxLength: 8 }),
  reps: fc.array(fc.integer({ min: 1, max: 6 }), { minLength: 8, maxLength: 8 }),
  hit: fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 8, maxLength: 8 }),
  edgeBits: fc.array(fc.boolean(), { minLength: 28, maxLength: 28 }),
  edgeOpts: fc.array(fc.record({ async: fc.boolean(), traffic: fc.constantFrom("read", "write", "both"), ratio: fc.integer({ min: 1, max: 50 }) }), { minLength: 28, maxLength: 28 }),
  rps: fc.integer({ min: 0, max: 100_000 }),
  read: fc.integer({ min: 0, max: 100 }),
  kb: fc.integer({ min: 1, max: 1000 }),
  m: fc.integer({ min: 1, max: 20 }),
  budget: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }),
  lat: fc.option(fc.integer({ min: 10, max: 5000 }), { nil: null }),
  transfer: fc.boolean(),
  always: fc.boolean(),
}).map((g) => {
  const nodes: ArchNode[] = [];
  for (let i = 0; i < g.n; i++) {
    const t = i === 0 ? REGISTRY.find((x) => x.id === "load_balancer")! : CORE[g.types[i]];
    const tier = t.tiers[Math.min(g.tiers[i], t.tiers.length - 1)];
    const config: ArchNode["config"] = {};
    if (t.settings.hitRatio !== undefined) config.cacheHitRatio = g.hit[i] / 100;
    if (t.settings.storageGb !== undefined) config.storageGb = 10 * (i + 1);
    nodes.push({ id: `n${i}`, type: t.id, tier: { instanceSize: tier, replicas: Math.min(g.reps[i], t.maxReplicas) }, config, position: { x: i, y: i } });
  }
  const edges: ArchEdge[] = [];
  let k = 0;
  for (let i = 0; i < g.n; i++) for (let j = i + 1; j < g.n; j++) {
    const o = g.edgeOpts[k];
    if (g.edgeBits[k] || (i === 0 && j === 1)) edges.push({ from: `n${i}`, to: `n${j}`, mode: o.async ? "async" : "sync", traffic: o.traffic as ArchEdge["traffic"], ratio: o.ratio / 10 });
    k++;
  }
  return {
    id: "prop", profile: "standard", ...META, nodes, edges,
    workload: { rps: g.rps, readRatio: g.read / 100, avgPayloadKB: g.kb, peakMultiplier: g.m, includeTransferOut: g.transfer, peakProvisioning: g.always ? "always" : "during_peak" },
    constraints: { budgetMonthlyUSD: g.budget, maxLatencyMs: g.lat },
  } as Architecture;
});

const opts = { seed: SEED, numRuns: RUNS };
const loads = (r: ReturnType<typeof runEngine>) => Object.fromEntries(Object.entries(r.figures).filter(([k]) => /\.load(\.|$)/.test(k)).map(([k, f]) => [k, f.value]));
const sumCost = (r: ReturnType<typeof runEngine>) => r.nodes.reduce((s, n) => s + (n.monthlyCost.value as number), 0);
const set = (a: Architecture, f: (x: Architecture) => void) => { const b = clone(a); f(b); return b; };

describe("properties", () => {
  it("1. more replicas never lower capacity or raise utilisation", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 0, max: 7 }), (a, i) => {
      const n = a.nodes[i % a.nodes.length];
      const t = REGISTRY.find((x) => x.id === n.type)!;
      if (n.tier.replicas >= t.maxReplicas) return;
      const r1 = runEngine(a, { skipReliability: true }), r2 = runEngine(set(a, (b) => { b.nodes[i % b.nodes.length].tier.replicas++; }), { skipReliability: true });
      const x = r1.nodes.find((q) => q.nodeId === n.id)!, y = r2.nodes.find((q) => q.nodeId === n.id)!;
      if (x.capacity && y.capacity) expect(y.capacity.value!).toBeGreaterThanOrEqual(x.capacity.value!);
      if (x.utilisation && y.utilisation) expect(y.utilisation.value!).toBeLessThanOrEqual(x.utilisation.value!);
    }), opts);
  });
  it("2. a larger tier never lowers capacity", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 0, max: 7 }), (a, i) => {
      const n = a.nodes[i % a.nodes.length];
      const t = REGISTRY.find((x) => x.id === n.type)!;
      const ti = t.tiers.indexOf(n.tier.instanceSize);
      if (ti < 0 || ti >= t.tiers.length - 1) return;
      const r1 = runEngine(a, { skipReliability: true }), r2 = runEngine(set(a, (b) => { b.nodes[i % b.nodes.length].tier.instanceSize = t.tiers[ti + 1]; }), { skipReliability: true });
      const x = r1.nodes.find((q) => q.nodeId === n.id)!, y = r2.nodes.find((q) => q.nodeId === n.id)!;
      if (x.capacity && y.capacity) expect(y.capacity.value!).toBeGreaterThanOrEqual(x.capacity.value!);
    }), opts);
  });
  it("3. a higher hit ratio never raises the load behind the cache", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 100_000 }), (h, rps) => {
      const a = set(sampleW1(), (b) => { b.workload.rps = rps; b.nodes[2].config.cacheHitRatio = h / 100; });
      const b = set(a, (x) => { x.nodes[2].config.cacheHitRatio = (h + 1) / 100; });
      const l1 = runEngine(a, { skipReliability: true }).nodes.find((n) => n.nodeId === "db1")!.totalRps.value!;
      const l2 = runEngine(b, { skipReliability: true }).nodes.find((n) => n.nodeId === "db1")!.totalRps.value!;
      expect(l2).toBeLessThanOrEqual(l1);
    }), opts);
  });
  it("4. multiplying RPS by k multiplies every stored load by k (to rounding)", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 2, max: 10 }), (a, k) => {
      const base = set(a, (b) => { b.workload.rps = Math.min(b.workload.rps, 10_000); });
      const r1 = loads(runEngine(base, { skipReliability: true })), r2 = loads(runEngine(set(base, (b) => { b.workload.rps *= k; }), { skipReliability: true }));
      for (const [id, v] of Object.entries(r1)) expect(Math.abs((r2[id] as number) - (v as number) * k)).toBeLessThanOrEqual(((k + 1) / 2) * 0.01 + 1e-9);
    }), opts);
  });
  it("5. changing a node's size changes no load figure", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 0, max: 7 }), (a, i) => {
      const n = a.nodes[i % a.nodes.length];
      const t = REGISTRY.find((x) => x.id === n.type)!;
      const b = set(a, (x) => { const m = x.nodes[i % x.nodes.length]; m.tier.instanceSize = t.tiers[t.tiers.length - 1]; m.tier.replicas = t.maxReplicas; });
      expect(loads(runEngine(b, { skipReliability: true }))).toEqual(loads(runEngine(a, { skipReliability: true })));
    }), opts);
  });
  it("6. a higher RPS never lowers any cost", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 1, max: 1000 }), (a, d) => {
      const r1 = runEngine(a, { skipReliability: true }), r2 = runEngine(set(a, (b) => { b.workload.rps += d; }), { skipReliability: true });
      for (const [k, f] of Object.entries(r1.figures)) if (k.includes(".cost") && f.value !== null && r2.figures[k]?.value !== null && r2.figures[k] && !k.startsWith("check.")) expect(r2.figures[k].value!, k).toBeGreaterThanOrEqual(f.value);
    }), opts);
  });
  it("7. a larger payload never lowers any cost", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 1, max: 100 }), (a, d) => {
      const r1 = runEngine(a, { skipReliability: true }), r2 = runEngine(set(a, (b) => { b.workload.avgPayloadKB += d; }), { skipReliability: true });
      for (const [k, f] of Object.entries(r1.figures)) if (k.includes(".cost") && !k.startsWith("check.") && f.value !== null && r2.figures[k] && r2.figures[k].value !== null) expect(r2.figures[k].value!, k).toBeGreaterThanOrEqual(f.value);
    }), opts);
  });
  it("8. raising the budget never turns a feasible design infeasible", () => {
    fc.assert(fc.property(designArb, fc.integer({ min: 1, max: 10_000 }), (a, d) => {
      const x = set(a, (b) => { b.constraints.budgetMonthlyUSD = b.constraints.budgetMonthlyUSD ?? 100; });
      const r1 = runEngine(x, { skipReliability: true });
      if (r1.verdict !== "FEASIBLE") return;
      expect(runEngine(set(x, (b) => { b.constraints.budgetMonthlyUSD! += d; }), { skipReliability: true }).verdict).toBe("FEASIBLE");
    }), opts);
  });
  it("9. a surge to the design's own multiplier gives the base result", () => {
    for (const s of SAMPLES) {
      const a = s.build();
      const r = surgeScenario(a, a.workload.peakMultiplier ?? 1);
      expect(r.unscaled.resultDigest).toBe(r.base.resultDigest);
    }
  });
  it("10. same input → same hash and same result digest", () => {
    fc.assert(fc.property(designArb, (a) => {
      const x = runEngine(a), y = runEngine(clone(a));
      expect(x.runHash).toBe(y.runHash);
      expect(x.resultDigest).toBe(y.resultDigest);
    }), { ...opts, numRuns: 50 });
  });
  it("11. shuffling node and edge order changes nothing", () => {
    fc.assert(fc.property(designArb, (a) => {
      const b = set(a, (x) => { x.nodes.reverse(); x.edges.reverse(); });
      const r1 = runEngine(a, { skipReliability: true }), r2 = runEngine(b, { skipReliability: true });
      expect(r2.runHash).toBe(r1.runHash);
      expect(r2.resultDigest).toBe(r1.resultDigest);
    }), opts);
  });
  it("12. labels and positions change neither the hash nor the result", () => {
    fc.assert(fc.property(designArb, (a) => {
      const b = set(a, (x) => x.nodes.forEach((n, i) => { n.label = `L${i}`; n.position = { x: 99 * i, y: 7 }; }));
      const r1 = runEngine(a, { skipReliability: true }), r2 = runEngine(b, { skipReliability: true });
      expect(r2.runHash).toBe(r1.runHash);
      expect(r2.resultDigest).toBe(r1.resultDigest);
    }), opts);
  });
  it("13. a design exported as JSON and loaded again has the same run hash", () => {
    fc.assert(fc.property(designArb, (a) => { expect(computeRunHash(JSON.parse(JSON.stringify(a)))).toBe(computeRunHash(a)); }), opts);
  });
  it("14. no figure is infinite or not-a-number; out-of-range input gives errors and no figures", () => {
    fc.assert(fc.property(designArb, (a) => {
      const r = runEngine(a, { skipReliability: true });
      for (const [k, f] of Object.entries(r.figures)) if (f.value !== null) expect(Number.isFinite(f.value), k).toBe(true);
    }), opts);
    const bad = set(sampleW1(), (b) => { b.workload.rps = -5; });
    const r = runEngine(bad);
    expect(r.verdict).toBe("INVALID");
    expect(Object.keys(r.figures)).toHaveLength(0);
    expect(r.issues.map((i) => i.code)).toContain("INVALID_WORKLOAD");
  });
  it("15. node costs (+ data sent out) sum exactly to the total", () => {
    fc.assert(fc.property(designArb, (a) => {
      const r = runEngine(a, { skipReliability: true });
      const total = Math.round((sumCost(r) + (r.transfer?.cost.value ?? 0)) * 100) / 100;
      expect(total).toBe(r.monthlyCost.value);
      expect(r.selfChecks.costsSum).toBe(true);
    }), opts);
  });
});

describe("determinism", () => {
  it("every sample gives the same result twice", () => {
    for (const s of SAMPLES) {
      const a = runEngine(s.build()), b = runEngine(s.build());
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  });
  it("profile, workload and model version are part of the hash", () => {
    const a = sampleW1();
    const ids = new Set([computeRunHash(a), computeRunHash({ ...a, profile: "advanced" }), computeRunHash({ ...a, workload: { ...a.workload, rps: 1001 } })]);
    expect(ids.size).toBe(3);
  });
});
