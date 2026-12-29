// The designs people open to learn the tool. They use the production profile, and sizes that pass with one copy lost, so
// what a newcomer sees first is what AWS would charge for something that works. The scored fixtures are in samples.ts.
import type { Architecture, Workload } from "@systemcraft/shared";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";
import { sampleDataPipeline, sampleSaas, sampleW1, w1CacheAside } from "./samples";

type Sizes = Record<string, [size: string, copies: number]>;

function example(from: Architecture, id: string, name: string, budget: number, sizes: Sizes): Architecture {
  return {
    ...from, id, name, profile: "production", constraints: { ...from.constraints, budgetMonthlyUSD: budget, requireN1: true },
    nodes: from.nodes.map((n) => { const s = sizes[n.id]; return s ? { ...n, tier: { instanceSize: s[0], replicas: s[1] } } : n; }),
  };
}

export const bookingExample = () => example(sampleW1(), "example-booking", "Booking marketplace", 2000,
  { lb1: ["lb.small", 1], api1: ["compute.small", 7], cache1: ["cache.small", 2], db1: ["sql.medium", 1] });

export const pipelineExample = () => example(sampleDataPipeline(), "example-pipeline", "Data pipeline", 2500,
  { api1: ["compute.small", 16], broker1: ["broker.small", 5], api2: ["compute.small", 7], db1: ["sql.large", 1] });

export const saasExample = () => example(sampleSaas(), "example-saas", "Multi-tenant SaaS", 1500, { api1: ["compute.small", 5], cache1: ["cache.small", 2] });

export const cacheAsideExample = () => example(w1CacheAside(), "example-cache-aside", "Booking marketplace, cache beside the database", 2000,
  { lb1: ["lb.small", 1], api1: ["compute.small", 7], cache1: ["cache.small", 2], db1: ["sql.medium", 1] });

/** 300 requests a second, ten times that for an hour each week. Orders wait in a queue, so the database never sees the rush. */
export function flashSaleExample(): Architecture {
  const workload: Workload = { rps: 300, readRatio: 0.8, avgPayloadKB: 2, peakMultiplier: 10, peakDurationMin: 60, peaksPerMonth: 4 };
  return {
    id: "example-flash-sale", name: "Flash-sale checkout", profile: "production", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION,
    workload, constraints: { budgetMonthlyUSD: 1250, maxLatencyMs: null, requireN1: true },
    nodes: [
      { id: "lb1", type: "load_balancer", label: "Public load balancer", tier: { instanceSize: "lb.small", replicas: 1 }, config: {}, position: { x: 0, y: 150 } },
      { id: "api1", type: "compute", label: "Checkout API", tier: { instanceSize: "compute.small", replicas: 19 }, config: {}, position: { x: 280, y: 150 } },
      { id: "cache1", type: "memory_cache", label: "Product cache", tier: { instanceSize: "cache.small", replicas: 2 }, config: { cacheHitRatio: 0.9 }, position: { x: 560, y: 40 } },
      { id: "queue1", type: "message_queue", label: "Orders waiting", tier: { instanceSize: "queue", replicas: 1 }, config: { hasDLQ: true }, position: { x: 560, y: 280 } },
      { id: "api2", type: "compute", label: "Order workers", tier: { instanceSize: "compute.small", replicas: 3 }, config: {}, position: { x: 840, y: 280 } },
      { id: "db1", type: "nosql_db", label: "Products and orders", tier: { instanceSize: "nosql.read", replicas: 1 }, config: { storageGb: 50 }, position: { x: 1120, y: 150 } },
    ],
    edges: [
      { from: "lb1", to: "api1", mode: "sync", traffic: "both", ratio: 1 },
      { from: "api1", to: "cache1", mode: "sync", traffic: "read", ratio: 1 },
      { from: "cache1", to: "db1", mode: "sync", traffic: "read", ratio: 1 },
      { from: "api1", to: "queue1", mode: "sync", traffic: "write", ratio: 1 },
      { from: "queue1", to: "api2", mode: "async", traffic: "write", ratio: 1 },
      { from: "api2", to: "db1", mode: "sync", traffic: "write", ratio: 1 },
    ],
  };
}

/** The first one opens for a new visitor. */
export const EXAMPLES: { id: string; label: string; build: () => Architecture }[] = [
  { id: "booking", label: "Booking marketplace", build: bookingExample },
  { id: "pipeline", label: "Data pipeline", build: pipelineExample },
  { id: "saas", label: "Multi-tenant SaaS", build: saasExample },
  { id: "flash-sale", label: "Flash-sale checkout", build: flashSaleExample },
  { id: "cache-aside", label: "Booking marketplace, cache beside the database", build: cacheAsideExample },
];
