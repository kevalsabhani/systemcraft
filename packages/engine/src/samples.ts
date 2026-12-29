// Sample designs: three sample systems (W1 opens by default), the flash-sale web template,
// and a cache-aside drawing.
import type { Architecture } from "@systemcraft/shared";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";
import { applyMutation } from "./mutations";

const META = { priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION } as const;

/** Design W1 / Sample 1: experience-booking marketplace. 1,000 RPS, 80% read, 75% hit ratio, $1,500 budget. */
export function sampleW1(): Architecture {
  return {
    id: "sample-w1", name: "Sample 1: booking marketplace", profile: "standard", ...META,
    workload: { rps: 1000, readRatio: 0.8, avgPayloadKB: 2 },
    constraints: { budgetMonthlyUSD: 1500, maxLatencyMs: null },
    nodes: [
      { id: "lb1", type: "load_balancer", label: "Public load balancer", tier: { instanceSize: "lb.small", replicas: 2 }, config: {}, position: { x: 0, y: 150 } },
      { id: "api1", type: "compute", label: "Booking API", tier: { instanceSize: "compute.small", replicas: 5 }, config: {}, position: { x: 280, y: 150 } },
      { id: "cache1", type: "memory_cache", label: "Package catalogue cache", tier: { instanceSize: "cache.small", replicas: 1 }, config: { cacheHitRatio: 0.75 }, position: { x: 560, y: 40 } },
      { id: "db1", type: "relational_db", label: "Bookings database", tier: { instanceSize: "sql.small", replicas: 1 }, config: { storageGb: 100 }, position: { x: 840, y: 150 } },
    ],
    edges: [
      { from: "lb1", to: "api1", mode: "sync", traffic: "both", ratio: 1 },
      { from: "api1", to: "cache1", mode: "sync", traffic: "read", ratio: 1 },
      { from: "cache1", to: "db1", mode: "sync", traffic: "read", ratio: 1 },
      { from: "api1", to: "db1", mode: "sync", traffic: "write", ratio: 1 },
    ],
  };
}

/** Sample 2: data pipeline, 500 RPS, 10% read, 4 KB, 5× peaks of 120 min, 30 a month, 240-min window, $800. */
export function sampleDataPipeline(): Architecture {
  return {
    id: "sample-pipeline", name: "Sample 2: data pipeline", profile: "standard", ...META,
    workload: { rps: 500, readRatio: 0.1, avgPayloadKB: 4, peakMultiplier: 5, peakDurationMin: 120, peaksPerMonth: 30, completionWindowMin: 240 },
    constraints: { budgetMonthlyUSD: 800, maxLatencyMs: null },
    nodes: [
      { id: "lb1", type: "load_balancer", label: "Ingest endpoint", tier: { instanceSize: "lb.medium", replicas: 1 }, config: {}, position: { x: 0, y: 150 } },
      { id: "api1", type: "compute", label: "Ingest service", tier: { instanceSize: "compute.small", replicas: 11 }, config: {}, position: { x: 280, y: 150 } },
      { id: "broker1", type: "message_broker", label: "Ingest broker", tier: { instanceSize: "broker.small", replicas: 3 }, config: {}, position: { x: 560, y: 10 } },
      { id: "api2", type: "compute", label: "Transform workers", tier: { instanceSize: "compute.small", replicas: 5 }, config: {}, position: { x: 840, y: 10 } },
      { id: "db1", type: "relational_db", label: "Warehouse", tier: { instanceSize: "sql.medium", replicas: 1 }, config: { storageGb: 500 }, position: { x: 1120, y: 150 } },
      { id: "store1", type: "object_storage", label: "Raw landing zone", tier: { instanceSize: "objectstore", replicas: 1 }, config: { storageGb: 1000 }, position: { x: 1120, y: -20 } },
    ],
    edges: [
      { from: "lb1", to: "api1", mode: "sync", traffic: "both", ratio: 1 },
      { from: "api1", to: "broker1", mode: "sync", traffic: "write", ratio: 1 },
      { from: "broker1", to: "api2", mode: "async", traffic: "write", ratio: 1 },
      { from: "api2", to: "db1", mode: "sync", traffic: "write", ratio: 1 },
      { from: "api2", to: "store1", mode: "sync", traffic: "write", ratio: 0.01 },
      { from: "api1", to: "db1", mode: "sync", traffic: "read", ratio: 1 },
    ],
  };
}

/** Sample 3: multi-tenant SaaS, 200 RPS, 90% read, 3× peaks, $1,500, 300 ms limit. */
export function sampleSaas(): Architecture {
  return {
    id: "sample-saas", name: "Sample 3: multi-tenant SaaS", profile: "standard", ...META, multiTenant: true,
    workload: { rps: 200, readRatio: 0.9, avgPayloadKB: 2, peakMultiplier: 3 },
    constraints: { budgetMonthlyUSD: 1500, maxLatencyMs: 300 },
    nodes: [
      { id: "gw1", type: "api_gateway", label: "Tenant API gateway", tier: { instanceSize: "apigw.tier1", replicas: 1 }, config: {}, position: { x: 0, y: 150 } },
      { id: "api1", type: "compute", label: "Tenant services", tier: { instanceSize: "compute.small", replicas: 3 }, config: {}, position: { x: 280, y: 150 } },
      { id: "cache1", type: "memory_cache", label: "Settings and roles cache", tier: { instanceSize: "cache.small", replicas: 1 }, config: { cacheHitRatio: 0.8 }, position: { x: 560, y: 40 } },
      { id: "db1", type: "relational_db", label: "Tenant database", tier: { instanceSize: "sql.small", replicas: 1 }, config: { storageGb: 100 }, position: { x: 840, y: 100 } },
      { id: "queue1", type: "message_queue", label: "Usage events", tier: { instanceSize: "queue", replicas: 1 }, config: {}, position: { x: 560, y: 280 } },
      { id: "fn1", type: "serverless", label: "Billing aggregator", tier: { instanceSize: "function", replicas: 1 }, config: {}, position: { x: 840, y: 280 } },
      { id: "nosql1", type: "nosql_db", label: "Usage records", tier: { instanceSize: "nosql.read", replicas: 1 }, config: { storageGb: 100 }, position: { x: 1120, y: 280 } },
    ],
    edges: [
      { from: "gw1", to: "api1", mode: "sync", traffic: "both", ratio: 1 },
      { from: "api1", to: "cache1", mode: "sync", traffic: "read", ratio: 1 },
      { from: "cache1", to: "db1", mode: "sync", traffic: "read", ratio: 1 },
      { from: "api1", to: "db1", mode: "sync", traffic: "write", ratio: 1 },
      { from: "api1", to: "queue1", mode: "sync", traffic: "write", ratio: 1 },
      { from: "queue1", to: "fn1", mode: "async", traffic: "write", ratio: 1 },
      { from: "fn1", to: "nosql1", mode: "sync", traffic: "write", ratio: 1 },
    ],
  };
}

/** The web template (W1's shape) on the flash-sale sentence: 2,000 RPS, 10× peaks, $3,000/month. */
export function flashSale(): Architecture {
  const a = sampleW1();
  a.id = "flash-sale"; a.name = "Flash-sale checkout (web template)";
  a.workload = { rps: 2000, readRatio: 0.8, avgPayloadKB: 2, peakMultiplier: 10 };
  a.constraints = { budgetMonthlyUSD: 3000, maxLatencyMs: null };
  a.nodes = a.nodes.map((n) => (n.id === "cache1" ? { ...n, config: {} } : n));
  return a;
}

/** The same W1 numbers drawn cache-aside (app → cache and app → db). The database still sees 400 RPS. */
export function w1CacheAside(): Architecture {
  const a = sampleW1();
  a.id = "w1-cache-aside"; a.name = "Sample 1, with the cache beside the database";
  a.nodes = a.nodes.map((n) => (n.id === "cache1" ? { ...n, config: { cacheHitRatio: 0.75, fronts: "db1" } } : n));
  a.edges = [
    { from: "lb1", to: "api1", mode: "sync", traffic: "both", ratio: 1 },
    { from: "api1", to: "cache1", mode: "sync", traffic: "read", ratio: 1 },
    { from: "api1", to: "db1", mode: "sync", traffic: "both", ratio: 1 },
  ];
  return a;
}

/** Shorter names for callers. */
export const goldenInline = sampleW1;
export const goldenCacheAside = w1CacheAside;
export const saas = sampleSaas;
export const dataPipeline = sampleDataPipeline;

/**
 * The generated 50-node design for timing: a load balancer, sixteen copies of
 * W1's compute → cache → database chain each fed a sixteenth of the traffic, and one queue on the write edge of the
 * first chain. Built by a fixed rule with no randomness.
 */
export function generated50(): Architecture {
  const w = sampleW1();
  const tier = (id: string) => ({ ...w.nodes.find((n) => n.id === id)!.tier });
  const cfg = (id: string) => ({ ...w.nodes.find((n) => n.id === id)!.config });
  const nodes: Architecture["nodes"] = [{ id: "lb1", type: "load_balancer", label: "Load balancer", tier: tier("lb1"), config: {}, position: { x: 0, y: 760 } }];
  const edges: Architecture["edges"] = [];
  for (let i = 1; i <= 16; i++) {
    const y = (i - 1) * 100;
    nodes.push(
      // W1's tiers and replica counts, so the reliability pass has W1's work to do on every chain
      { id: `api${i}`, type: "compute", label: `API ${i}`, tier: tier("api1"), config: cfg("api1"), position: { x: 260, y } },
      { id: `cache${i}`, type: "memory_cache", label: `Cache ${i}`, tier: tier("cache1"), config: cfg("cache1"), position: { x: 520, y } },
      { id: `db${i}`, type: "relational_db", label: `Database ${i}`, tier: tier("db1"), config: cfg("db1"), position: { x: 780, y } },
    );
    edges.push(
      { from: "lb1", to: `api${i}`, mode: "sync", traffic: "both", ratio: 1 / 16 },
      { from: `api${i}`, to: `cache${i}`, mode: "sync", traffic: "read", ratio: 1 },
      { from: `cache${i}`, to: `db${i}`, mode: "sync", traffic: "read", ratio: 1 },
      { from: `api${i}`, to: `db${i}`, mode: "sync", traffic: "write", ratio: 1 },
    );
  }
  // no budget: sixteen chains cost more than W1's, and a failing design would skip the reliability pass being timed
  const base: Architecture = { ...w, id: "generated-50", name: "Generated 50-node design (timing)", constraints: { ...w.constraints, budgetMonthlyUSD: null }, nodes, edges };
  const q = applyMutation(base, { kind: "insert_queue", edge: "api1~db1" });
  return q.ok ? q.arch : base;
}

export const SAMPLES: { id: string; label: string; build: () => Architecture }[] = [
  { id: "w1", label: "Sample 1: booking marketplace", build: sampleW1 },
  { id: "pipeline", label: "Sample 2: data pipeline", build: sampleDataPipeline },
  { id: "saas", label: "Sample 3: multi-tenant SaaS", build: sampleSaas },
  { id: "flash-sale", label: "Flash-sale checkout (template)", build: flashSale },
  { id: "w1-cache-aside", label: "Sample 1, with the cache beside the database", build: w1CacheAside },
];
