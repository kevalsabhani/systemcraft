// The designs the Architect is measured on: by run-eval.ts, and by architect-best.ts, which searches further than the
// Architect may so that run-eval.ts has a cost to compare with.
import type { Architecture, QualConstraint } from "@systemcraft/shared";
import { clone, flashSale, sampleDataPipeline, sampleSaas, sampleW1 } from "@systemcraft/engine";

const withC = (a: Architecture, f: (x: Architecture) => void) => { const b = clone(a); f(b); return b; };
const smallWrites = (): Architecture => ({
  ...clone(sampleW1()), id: "small-writes", name: "Small, mostly writes",
  nodes: [
    { id: "l1", type: "load_balancer", label: "Front", tier: { instanceSize: "lb.small", replicas: 1 }, config: {}, position: { x: 0, y: 0 } },
    { id: "s1", type: "compute", label: "App", tier: { instanceSize: "compute.small", replicas: 2 }, config: {}, position: { x: 250, y: 0 } },
    { id: "d1", type: "relational_db", label: "Store", tier: { instanceSize: "sql.small", replicas: 1 }, config: { storageGb: 120 }, position: { x: 500, y: 0 } },
  ],
  edges: [{ from: "l1", to: "s1", mode: "sync", traffic: "both", ratio: 1 }, { from: "s1", to: "d1", mode: "sync", traffic: "both", ratio: 1 }],
  workload: { rps: 300, readRatio: 0.2, avgPayloadKB: 2, peakMultiplier: 2, peakDurationMin: 60, completionWindowMin: 240 }, constraints: { budgetMonthlyUSD: 900, maxLatencyMs: 300 },
});

/** A three-part chain, or the same with a cache beside the database. Random designs like these once cost up to a fifth
 *  more than they had to, because a queue pays off only as a broker. */
const chain = (cache: number | null, o: { front: number; app: number; db: string; gb: number; calls: number; reads: number; peak: number; limit: number }): Architecture => ({
  ...clone(sampleW1()), id: "chain", name: "Chain",
  nodes: [
    { id: "l", type: "load_balancer", label: "Front", tier: { instanceSize: "lb.small", replicas: o.front }, config: {}, position: { x: 0, y: 0 } },
    { id: "s", type: "compute", label: "App", tier: { instanceSize: "compute.medium", replicas: o.app }, config: {}, position: { x: 250, y: 0 } },
    { id: "d", type: "relational_db", label: "Store", tier: { instanceSize: o.db, replicas: 1 }, config: { storageGb: o.gb }, position: { x: 750, y: 0 } },
    ...(cache === null ? [] : [{ id: "c", type: "memory_cache", label: "Cache", tier: { instanceSize: "cache.small", replicas: 1 }, config: { cacheHitRatio: cache }, position: { x: 500, y: -150 } }]),
  ],
  edges: [
    { from: "l", to: "s", mode: "sync", traffic: "both", ratio: 1 },
    ...(cache === null ? [{ from: "s", to: "d", mode: "sync" as const, traffic: "both" as const, ratio: o.calls }]
      : [{ from: "s", to: "c", mode: "sync" as const, traffic: "read" as const, ratio: 1 }, { from: "c", to: "d", mode: "sync" as const, traffic: "read" as const, ratio: 1 }, { from: "s", to: "d", mode: "sync" as const, traffic: "write" as const, ratio: 1 }]),
  ],
  workload: { rps: 300, readRatio: o.reads, avgPayloadKB: 2, peakMultiplier: o.peak, peakDurationMin: 60, completionWindowMin: 60 }, constraints: { budgetMonthlyUSD: 600, maxLatencyMs: o.limit },
});

export const ARCH_CASES: { id: string; build: () => Architecture; constraints?: QualConstraint[];
  /** the verdict and the best (or closest) design's monthly cost, written down so that a search that goes wrong is seen */
  expect: ["FEASIBLE" | "INFEASIBLE", number] }[] = [
  { id: "A1 flash-sale template", expect: ["FEASIBLE", 1478.08], build: flashSale },
  { id: "A2 W1", expect: ["FEASIBLE", 322.15], build: sampleW1 },
  { id: "A3 W1 at a $300 budget", expect: ["INFEASIBLE", 322.15], build: () => withC(sampleW1(), (b) => { b.constraints.budgetMonthlyUSD = 300; }) },
  { id: "A4 W1 at 10 KB with data sent out", expect: ["INFEASIBLE", 0], build: () => withC(sampleW1(), (b) => { b.workload.avgPayloadKB = 10; b.workload.includeTransferOut = true; }) },
  { id: "A5 W1 at a 3× surge", expect: ["FEASIBLE", 400.01], build: () => withC(sampleW1(), (b) => { b.workload.peakMultiplier = 3; }) },
  // A6 was $571.77 with a total alone in view: that design misses 100 ms between peaks, so it had to stay on all month at more than twice the price
  { id: "A6 W1 at a 5× surge, 100 ms limit", expect: ["FEASIBLE", 607.81], build: () => withC(sampleW1(), (b) => { b.workload.peakMultiplier = 5; b.constraints.maxLatencyMs = 100; }) },
  { id: "A7 Sample 2", expect: ["FEASIBLE", 573.73], build: sampleDataPipeline },
  { id: "A8 Sample 3", expect: ["FEASIBLE", 271.88], build: sampleSaas },
  { id: "A9 Sample 3, tenant DB strongly consistent", expect: ["FEASIBLE", 309.11], build: sampleSaas, constraints: [{ kind: "require_strong_consistency", node: "db1" }] },
  // A10 and A13 were $1,588.74 and $317.06 while a load balancer was allowed to write to a queue, which AWS cannot do
  { id: "A10 flash sale, db1 kept as is", expect: ["FEASIBLE", 1588.93], build: flashSale, constraints: [{ kind: "keep_component", node: "db1" }] },
  { id: "A11 W1 at a 10× peak, 200 ms limit, bookings strongly consistent", expect: ["FEASIBLE", 1022.01], build: () => withC(sampleW1(), (b) => { b.workload.peakMultiplier = 10; b.constraints.maxLatencyMs = 200; }), constraints: [{ kind: "require_strong_consistency", node: "db1" }] },
  { id: "A12 small, mostly writes: a saving that needs two changes", expect: ["FEASIBLE", 189.69], build: smallWrites },
  { id: "A13 chain at a 4× peak: a saving that needs three changes", expect: ["FEASIBLE", 350.59], build: () => chain(null, { front: 2, app: 2, db: "sql.medium", gb: 50, calls: 2, reads: 0.5, peak: 4, limit: 600 }) },
  { id: "A14 chain with a cache at an 8× peak: two changes beat the best single one", expect: ["FEASIBLE", 327.78], build: () => chain(0.6, { front: 3, app: 1, db: "sql.small", gb: 120, calls: 1, reads: 0.65, peak: 8, limit: 300 }) },
];
