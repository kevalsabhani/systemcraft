// Golden fixtures. The expected values of fixtures 1 to 12 were worked by hand from the base price chart, not by this
// engine. V-cases cover edge cases and extensions, and were checked by hand too.
import type { Architecture, EngineResult, Mutation } from "@systemcraft/shared";
import { runEngine, sampleW1, sampleDataPipeline, sampleSaas, flashSale, w1CacheAside, evaluateScenario, clone, applyAll } from "@systemcraft/engine";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";

export interface NodeExpect {
  load?: number; us?: number; ub?: number; u?: number | null; health?: string;
  latency?: number; latencyState?: string; cost?: number; tier?: string; replicas?: number; normalReplicas?: number;
  backlog?: number; drain?: number; lag?: number; requestsMonth?: number; costComponents?: Record<string, number>;
}
export interface GoldenCase {
  id: string;
  title: string;
  source: string;
  run: () => EngineResult;
  expect: {
    verdict?: string;
    cost?: number;
    costAlways?: number;
    costDuringPeak?: number;
    worst?: number;
    worstState?: string;
    expected?: number;
    availability?: number;
    /** still passes every check after any one part loses one copy */
    resilient?: boolean;
    transfer?: number;
    criticalPath?: string[];
    failed?: string[];
    nodes?: Record<string, NodeExpect>;
    issues?: string[];
    /** cost lines by id ("lb.capacity_units"), and percentiles of the worst path */
    lines?: Record<string, number>;
    p95?: number;
    p99?: number;
  };
}

const META = { priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION } as const;
const PDF = "systemcraft_data.pdf";
const surge = (k: number): Mutation => ({ kind: "set_workload", key: "peakMultiplier", value: k });
const scen = (base: () => Architecture, mutations: Mutation[], sizing: "none" | "repair" | "optimise" = "repair") => () => evaluateScenario(base(), { id: "g", label: "g", mutations, sizing }).result;
const fixed = (base: () => Architecture, mutations: Mutation[]) => () => { const r = applyAll(base(), mutations); if (!r.ok) throw new Error(r.reason); return runEngine(r.arch); };
const w1With = (f: (a: Architecture) => void) => () => { const a = sampleW1(); f(a); return a; };

export const GOLDEN: GoldenCase[] = [
  {
    id: "F1-w1", title: "Design W1 at 2 KB (the worked example)", source: `${PDF}, fixture 1`, run: () => runEngine(sampleW1()),
    expect: {
      verdict: "FEASIBLE", cost: 322.15, costAlways: 322.15, worst: 127.09, expected: 111.87, criticalPath: ["lb1", "api1", "cache1", "db1"],
      availability: 0.984976, // beyond the document, by hand: 0.9999 for the managed balancer × 0.995³ for three parts in one zone each
      nodes: {
        lb1: { load: 1000, us: 50, health: "healthy", latency: 1, cost: 44.54 },
        api1: { load: 1000, us: 80, health: "warning", latency: 100, cost: 180.2 },
        cache1: { load: 800, us: 8, health: "healthy", latency: 1.09, cost: 37.96 },
        db1: { load: 400, us: 80, health: "warning", latency: 25, cost: 59.45, costComponents: { instances: 47.45, storage: 12 } },
      },
    },
  },
  {
    id: "F2a-w1-transfer", title: "W1 with data sent out switched on", source: `${PDF}, fixture 2`, run: () => runEngine(w1With((a) => { a.workload.includeTransferOut = true; })()),
    expect: { verdict: "FEASIBLE", cost: 700.58, transfer: 378.43, worst: 127.09 },
  },
  {
    id: "F2b-w1-10kb-transfer", title: "W1 at 10 KB with data sent out", source: `${PDF}, fixture 2`, run: () => runEngine(w1With((a) => { a.workload.includeTransferOut = true; a.workload.avgPayloadKB = 10; })()),
    expect: { verdict: "INFEASIBLE", cost: 2214.31, transfer: 1892.16, worst: 127.09, failed: ["budget"] },
  },
  {
    id: "F2c-w1-gateway", title: "W1's workload through an API gateway", source: `${PDF}, fixture 2`, run: fixed(sampleW1, [{ kind: "swap_type", node: "lb1", toType: "api_gateway" }]),
    // 322.15 − 44.54 + 2,395.20; 5 + 100 + 1.09 + 25 ms
    expect: { verdict: "INFEASIBLE", cost: 2672.81, worst: 131.09, failed: ["budget"], nodes: { lb1: { cost: 2395.2, u: null, health: "healthy", latency: 5 } } },
  },
  {
    id: "F3a-surge3-unscaled", title: "W1, 3× surge, unscaled", source: `${PDF}, fixture 3`, run: fixed(sampleW1, [surge(3)]),
    expect: {
      verdict: "INFEASIBLE", cost: 322.15, worstState: "SATURATED", failed: ["capacity"],
      nodes: { api1: { us: 240, health: "critical", latencyState: "SATURATED" }, db1: { us: 240, health: "critical" }, lb1: { us: 150, health: "critical" }, cache1: { us: 24, latency: 1.32 } },
    },
  },
  {
    id: "F3b-surge3-scaled", title: "W1, 3× surge, scaled in repair mode", source: `${PDF}, fixture 3`, run: scen(sampleW1, [surge(3)]),
    expect: {
      verdict: "FEASIBLE", cost: 400.01, costDuringPeak: 400.01, costAlways: 686.75, worst: 287.32,
      nodes: {
        api1: { tier: "compute.small", replicas: 13, normalReplicas: 5, us: 92.31, cost: 181.78 },
        db1: { tier: "sql.medium", replicas: 1, us: 80, latency: 25, cost: 134.64 },
        lb1: { tier: "lb.medium", replicas: 1, us: 60, cost: 45.63 },
        cache1: { us: 24 },
      },
    },
  },
  {
    id: "F3c-vertical-sql-large", title: "Vertical vs horizontal at 3×: db1 on sql_large × 1", source: `${PDF}, fixture 3 table`, run: fixed(sampleW1, [surge(3), { kind: "set_tier", node: "db1", tier: "sql_large" }]),
    // 322.15 − 59.45 + 258.01; the service is still too small
    expect: { verdict: "INFEASIBLE", cost: 520.71, worstState: "SATURATED", failed: ["capacity"], nodes: { db1: { us: 40, latency: 8.33, cost: 258.01 } } },
  },
  {
    id: "F3d-horizontal-sql-small-3", title: "Vertical vs horizontal at 3×: db1 on sql_small × 3 (write-bound)", source: `${PDF}, fixture 3 table`, run: fixed(sampleW1, [surge(3), { kind: "set_replicas", node: "db1", replicas: 3 }]),
    // 322.15 − 59.45 + 328.73
    expect: { verdict: "INFEASIBLE", cost: 591.43, worstState: "SATURATED", failed: ["capacity"], nodes: { db1: { us: 137.14, latencyState: "SATURATED", cost: 328.73 } } },
  },
  {
    id: "F3e-sql-medium-3", title: "Vertical vs horizontal at 3×: db1 on sql_medium × 3", source: `${PDF}, fixture 3 table`, run: fixed(sampleW1, [surge(3), { kind: "set_tier", node: "db1", tier: "sql_medium" }, { kind: "set_replicas", node: "db1", replicas: 3 }]),
    // 322.15 − 59.45 + 403.92
    expect: { verdict: "INFEASIBLE", cost: 666.62, worstState: "SATURATED", failed: ["capacity"], nodes: { db1: { us: 53.33, latency: 10.71, cost: 403.92 } } },
  },
  {
    id: "F4-read-replica", title: "3× surge with a read replica (sql_medium × 2)", source: `${PDF}, fixture 4`,
    run: scen(sampleW1, [surge(3), { kind: "set_tier", node: "db1", tier: "sql_medium" }, { kind: "set_replicas", node: "db1", replicas: 2 }]),
    expect: { verdict: "FEASIBLE", cost: 534.65, costAlways: 821.39, worst: 274.82, nodes: { db1: { us: 60, latency: 12.5, cost: 269.28 } } },
  },
  {
    id: "F5-nosql-swap", title: "3× surge with the database swapped to NoSQL", source: `${PDF}, fixture 5`,
    run: scen(sampleW1, [surge(3), { kind: "swap_type", node: "db1", toType: "nosql_db" }]),
    expect: { verdict: "FEASIBLE", cost: 694.21, worst: 267.32, nodes: { db1: { cost: 428.84, u: null, costComponents: { reads: 69.08, writes: 334.76, storage: 25 } } } },
  },
  {
    id: "F6a-queue-5x", title: "5× surge with a queue on api1~db1", source: `${PDF}, fixture 6`,
    run: scen(sampleW1, [surge(5), { kind: "insert_queue", edge: "api1~db1" }]),
    expect: {
      verdict: "FEASIBLE", cost: 662.27, costAlways: 1271.59, worst: 322.67,
      nodes: {
        api1: { replicas: 22 }, lb1: { tier: "lb.medium", replicas: 2 },
        db1: { tier: "sql.medium", us: 66.67, ub: 66.67, backlog: 2070000, drain: 33.66, health: "saturated_draining" },
        q_e51b8de1: { backlog: 2070000, lag: 28.16, cost: 214.85 },
      },
    },
  },
  {
    id: "F6b-no-queue-5x", title: "5× surge without the queue", source: `${PDF}, fixture 6`, run: scen(sampleW1, [surge(5)]),
    expect: { verdict: "FEASIBLE", cost: 570.79, costAlways: 1180.11, worst: 237.67, nodes: { db1: { tier: "sql.large" } } },
  },
  {
    id: "F7-window-20", title: "Fixture 6's design with a 20-minute completion window", source: `${PDF}, fixture 7`,
    run: () => { const s = evaluateScenario(sampleW1(), { id: "g", label: "g", mutations: [surge(5), { kind: "insert_queue", edge: "api1~db1" }], sizing: "repair" }); const a = clone(s.architecture); a.workload.completionWindowMin = 20; return runEngine(a); },
    // the cost and latency of fixture 6: a window changes neither
    expect: { verdict: "INFEASIBLE", cost: 662.27, worst: 322.67, failed: ["drain"], nodes: { db1: { drain: 33.66, health: "critical" } } },
  },
  {
    id: "F8-flash-nosql", title: "Flash-sale web template with NoSQL, sized", source: `${PDF}, fixture 8`,
    run: scen(flashSale, [{ kind: "swap_type", node: "db1", toType: "nosql_db" }], "optimise"),
    expect: {
      verdict: "FEASIBLE", cost: 1478.08, costAlways: 4202.11, worst: 351,
      nodes: {
        lb1: { tier: "lb.medium", replicas: 5 }, api1: { tier: "compute.small", replicas: 85, normalReplicas: 9, cost: 339.37 }, cache1: { tier: "cache.small", replicas: 2 },
        db1: { costComponents: { reads: 114.72, writes: 694.92, storage: 25 } },
      },
    },
  },
  {
    id: "F8b-flash-nosql-transfer", title: "Fixture 8 with data sent out", source: `${PDF}, fixture 8`,
    run: () => { const s = evaluateScenario(flashSale(), { id: "g", label: "g", mutations: [{ kind: "swap_type", node: "db1", toType: "nosql_db" }], sizing: "optimise" }); const a = clone(s.architecture); a.workload.includeTransferOut = true; return runEngine(a); },
    expect: { verdict: "FEASIBLE", cost: 2272.27, transfer: 794.19, worst: 351 },
  },
  {
    id: "F9-sample3", title: "Sample 3: multi-tenant SaaS", source: `${PDF}, fixture 9`, run: () => runEngine(sampleSaas()),
    expect: {
      verdict: "FEASIBLE", cost: 776.52, costAlways: 848.21, worst: 113.59, criticalPath: ["gw1", "api1", "cache1", "db1"],
      nodes: { gw1: { cost: 508.22, requestsMonth: 531360000 }, api1: { replicas: 3, normalReplicas: 1, us: 80 }, db1: { us: 33.6 }, cache1: { us: 5.4 } },
    },
  },
  {
    id: "F10-sample3-100ms", title: "Sample 3 with a 100 ms latency limit", source: `${PDF}, fixture 10`, run: () => runEngine((() => { const a = sampleSaas(); a.constraints.maxLatencyMs = 100; return a; })()),
    expect: { verdict: "INFEASIBLE", failed: ["latency"], cost: 776.52, worst: 113.59 },
  },
  {
    id: "F11-sample2", title: "Sample 2: data pipeline", source: `${PDF}, fixture 11`, run: () => runEngine(sampleDataPipeline()),
    expect: {
      verdict: "FEASIBLE", cost: 573.73, costAlways: 924.78, worst: 321, criticalPath: ["lb1", "api1", "db1"],
      nodes: {
        api1: { us: 90.91, normalReplicas: 3 }, api2: { us: 0, ub: 180, drain: 172.88, health: "saturated_draining", normalReplicas: 2 },
        broker1: { us: 75, cost: 99.87 }, store1: { load: 22.5 }, db1: { us: 16.67, ub: 150, drain: 139.46, health: "saturated_draining" }, lb1: { us: 50 },
      },
    },
  },
  {
    id: "F12-diagnostics", title: "A cycle, a disconnected node and a missing setting", source: `${PDF}, fixture 12`,
    run: () => {
      const a = sampleW1();
      a.edges.push({ from: "db1", to: "api1", mode: "sync", traffic: "both", ratio: 1 });
      a.nodes.push({ id: "fn9", type: "serverless", tier: { instanceSize: "function", replicas: 1 }, config: {} });
      a.nodes = a.nodes.map((n) => (n.id === "cache1" ? { ...n, config: {} } : n));
      return runEngine(a);
    },
    // the default hit ratio of 80% leaves the database 360 a second: 1 + 100 + 1.09 + 5 ÷ 0.28 ms
    expect: { verdict: "FEASIBLE", cost: 322.15, worst: 119.94, issues: ["CYCLE_BROKEN", "DISCONNECTED_NODE", "MISSING_SETTING_DEFAULTED"], nodes: { fn9: { load: 0, cost: 0 }, cache1: { us: 8 } } },
  },
  // ---- extensions and edge cases (checked by hand) ----
  {
    id: "V1-cache-aside", title: "W1 drawn cache-aside: the database still sees 400 RPS", source: "hand-checked: 800 × (1 − 0.75) + 200 = 400", run: () => runEngine(w1CacheAside()),
    expect: { verdict: "FEASIBLE", cost: 322.15, worst: 126, nodes: { db1: { load: 400, us: 80 } } },
  },
  {
    id: "V2-empty", title: "Empty design", source: "edge case", run: () => runEngine({ id: "e", profile: "standard", ...META, nodes: [], edges: [], workload: { rps: 100, readRatio: 0.5, avgPayloadKB: 1 }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null } }),
    expect: { verdict: "FEASIBLE", cost: 0, worst: 0, issues: ["EMPTY_DESIGN"] },
  },
  {
    id: "V3-zero-rps", title: "0 RPS: provisioned costs still apply, latency = base latency", source: "edge case", run: () => runEngine(w1With((a) => { a.workload.rps = 0; })()),
    expect: { verdict: "FEASIBLE", cost: 322.15, worst: 27, nodes: { api1: { load: 0, us: 0, latency: 20 } } },
  },
  {
    id: "V4-async-without-queue", title: "An async edge that does not leave a queue stays sync", source: "load rules",
    run: () => runEngine(w1With((a) => { a.edges = a.edges.map((e) => (e.from === "api1" && e.to === "db1" ? { ...e, mode: "async" } : e)); })()),
    expect: { verdict: "FEASIBLE", cost: 322.15, worst: 127.09, issues: ["ASYNC_WITHOUT_QUEUE"], nodes: { db1: { us: 80 } } },
  },
  {
    id: "V5-queue-without-consumer", title: "A queue with no consumer", source: "queue rules",
    run: () => runEngine(w1With((a) => { a.nodes.push({ id: "queue1", type: "message_queue", tier: { instanceSize: "queue", replicas: 1 }, config: {} }); a.edges.push({ from: "api1", to: "queue1", mode: "sync", traffic: "write", ratio: 1 }); })()),
    // 322.15, plus 200 writes × 2,628,000 = 525.6 million queue requests × $0.40
    expect: { verdict: "FEASIBLE", cost: 532.39, worst: 127.09, issues: ["QUEUE_WITHOUT_CONSUMER"] },
  },
  {
    id: "V5b-edge-from-sink", title: "An edge leaving a data store carries nothing", source: "edge case",
    run: () => runEngine(w1With((a) => { a.nodes.push({ id: "store1", type: "object_storage", tier: { instanceSize: "objectstore", replicas: 1 }, config: { storageGb: 10 } }); a.edges.push({ from: "db1", to: "store1", mode: "sync", traffic: "both", ratio: 1 }); })()),
    expect: { verdict: "FEASIBLE", worst: 127.09, issues: ["EDGE_FROM_SINK"], cost: 322.35, nodes: { store1: { load: 0, cost: 0.2 } } },
  },
  {
    id: "V6-invalid", title: "Invalid input: unknown tier and dangling edge", source: "input checks",
    run: () => runEngine(w1With((a) => { a.nodes[0].tier.instanceSize = "sql.huge"; a.edges.push({ from: "api1", to: "nope", mode: "sync" }); })()),
    expect: { verdict: "INVALID", issues: ["UNKNOWN_TIER", "DANGLING_EDGE"] },
  },
  {
    id: "V7-legacy-v1-design", title: "An older design file still loads", source: "older design files",
    run: () => runEngine({
      id: "legacy", profile: "standard", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: "capmodel-v1",
      workload: { rps: 1000, readRatio: 0.8, avgPayloadKB: 2 }, constraints: { budgetMonthlyUSD: 1500, maxLatencyMs: 150 },
      nodes: [
        { id: "lb", type: "load_balancer", tier: { instanceSize: "lb.small", replicas: 2 }, config: {} },
        { id: "app", type: "compute", tier: { instanceSize: "compute.small", replicas: 5 }, config: {} },
        { id: "cache", type: "cache", tier: { instanceSize: "cache.small", replicas: 1 }, config: { cacheHitRatio: 0.75 } },
        { id: "db", type: "relational_db", tier: { instanceSize: "sql.small", replicas: 1 }, config: { storageGb: 100 } },
      ],
      edges: [{ from: "lb", to: "app", mode: "sync" }, { from: "app", to: "cache", mode: "sync", ops: "read" }, { from: "cache", to: "db", mode: "sync" }, { from: "app", to: "db", mode: "sync", ops: "write" }],
    }),
    expect: { verdict: "FEASIBLE", cost: 322.15, worst: 127.09 },
  },
];
