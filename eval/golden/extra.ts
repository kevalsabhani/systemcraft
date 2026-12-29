// Hand-worked cases outside the base price chart and samples: the production profile's charges, charges by use, and the
// latency percentiles. They have their own count, so that the golden set stays the original 28 cases.
import type { Architecture } from "@systemcraft/shared";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK } from "@systemcraft/knowledge";
import { runEngine } from "@systemcraft/engine";
import type { GoldenCase } from "./cases";

type Part = [id: string, type: string, size: string, copies: number, config?: object, commitment?: string, entryShare?: number];
type Link = [from: string, to: string, settings?: object];
const design = (profile: string, parts: Part[], links: Link[], workload: object) => ({
  id: "extra", name: "extra", profile, priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION,
  nodes: parts.map(([id, type, instanceSize, replicas, config, commitment, entryShare]) => ({ id, type, tier: { instanceSize, replicas }, config: config ?? {}, ...(commitment ? { commitment } : {}), ...(entryShare ? { entryShare } : {}) })),
  edges: links.map(([from, to, settings]) => ({ from, to, mode: "sync", traffic: "both", ratio: 1, ...settings })),
  workload: { rps: 200, readRatio: 0.8, avgPayloadKB: 4, peakMultiplier: 1, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null },
}) as unknown as Architecture;
const three: Part[] = [["lb", "load_balancer", "lb.small", 1], ["app", "compute", "compute.small", 2], ["db", "relational_db", "sql.small", 1, { storageGb: 100 }]];
const links: Link[] = [["lb", "app"], ["app", "db"]];
const AWS = "AWS price list, by hand";

export const EXTRA: GoldenCase[] = [
  {
    id: "X1-production", title: "Production profile: load balancer, service and database, every charge", source: AWS, run: () => runEngine(design("production", three, links, {})),
    // 200/s × 2,628,000 s = 525.6 million requests. Capacity units: 2.88 GB an hour × 730 h × $0.008. Logs: 262.8 GB × $0.50.
    // Data out: 1,681.92 GB × $0.09. Zones: 2,102.4 GB × ½ × $0.01. CPU credits: (0.4 − 0.2) × 2 × 730 h × $0.075.
    expect: { verdict: "FEASIBLE", cost: 538.41, worst: 33.14, lines: { "lb.hours": 16.43, "lb.capacity_units": 16.82, "app.instances": 72.08, "app.logs": 131.4, "db.instances": 47.45, "db.standby": 47.45, "db.storage": 11.5, "db.standby_storage": 11.5, "db.cpu_credits": 21.9, "system.data_out": 151.37, "system.cross_zone": 10.51 } },
  },
  {
    id: "X2-production-peak", title: "The same at a 4× peak: the load balancer's capacity units rise for the peak hours only", source: AWS, run: () => runEngine(design("production", three, links, { peakMultiplier: 4 })),
    // four one-hour peaks: (2.88 × 726 + 11.52 × 4) = 2,136.96 LCU-hours × $0.008; logs 534.24 million × 0.5 KB × $0.50
    expect: { verdict: "INFEASIBLE", cost: 543.87, worstState: "SATURATED", failed: ["capacity"], lines: { "lb.capacity_units": 17.1, "app.logs": 133.56, "system.data_out": 153.86, "system.cross_zone": 10.68 } },
  },
  {
    id: "X3-cdn", title: "A CDN's data sent out", source: "Price chart, by hand", run: () => runEngine(design("standard", [["cdn", "cdn", "cdn", 1], ["app", "compute", "compute.small", 1]], [["cdn", "app"]], { rps: 100, readRatio: 1, avgPayloadKB: 10 })),
    // 262.8 million reads × 10 KB = 2,628 GB × $0.09, plus one service at $36.04
    expect: { verdict: "FEASIBLE", cost: 272.56, worst: 33.33, lines: { "cdn.egress": 236.52, "app.instances": 36.04 } },
  },
  {
    id: "X4-billing-units", title: "A queue bills a 100 KB message as two 64 KB units", source: AWS,
    run: () => runEngine(design("production", [["app", "compute", "compute.small", 2], ["q", "message_queue", "queue", 1], ["w", "compute", "compute.small", 2]], [["app", "q"], ["q", "w"]], { rps: 10, readRatio: 0, avgPayloadKB: 100 })),
    // 26.28 million × 3 calls (send, receive, delete) × 2 units = 157.68 million × $0.40
    expect: { verdict: "FEASIBLE", cost: 220.37, worst: 40.01, lines: { "q.requests": 63.07 } },
  },
  {
    id: "X5-data-moved", title: "A NAT gateway's hours and the data it moves", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["nat", "nat_gateway", "nat.base", 1, { units: { gateways: 1 } }], ["app", "compute", "compute.small", 1]], [["nat", "app"]], { rps: 100, readRatio: 0.5, avgPayloadKB: 10 })),
    // one gateway at $32.85, 262.8 million × 10 KB = 2,628 GB × $0.05, one service at $36.04; 1 ms through the gateway + 33.33
    expect: { verdict: "FEASIBLE", cost: 200.29, worst: 34.33, lines: { "nat.gateways": 32.85, "nat.data": 131.4, "app.instances": 36.04 } },
  },
  {
    id: "X6-percentiles", title: "p95 and p99 of one part at half load", source: "Exponential response time: mean × ln 20 and mean × ln 100", run: () => runEngine(design("standard", [["app", "compute", "compute.small", 1]], [], { rps: 125 })),
    // 20 ms ÷ (1 − 0.5) = 40 ms; 40 × 2.9957 and 40 × 4.6052
    expect: { verdict: "FEASIBLE", cost: 36.04, worst: 40, p95: 119.83, p99: 184.21 },
  },
  {
    id: "X7-commitment", title: "X1 with a one-year commitment for the service and the database", source: AWS,
    run: () => runEngine(design("production", [three[0], ["app", "compute", "compute.small", 2, {}, "ri_1y"], ["db", "relational_db", "sql.small", 1, { storageGb: 100 }, "ri_1y"]], links, {})),
    // 20% off containers: $72.08 × 0.8 = $57.66. 22.8% off the database and its standby: $47.45 × 0.772 = $36.63 each. The rest as in X1.
    expect: { verdict: "FEASIBLE", cost: 502.35, worst: 33.14, lines: { "app.instances": 57.66, "app.logs": 131.4, "db.instances": 36.63, "db.standby": 36.63 } },
  },
  {
    id: "X8-percentiles-chain", title: "p95 and p99 along two parts, each at half load", source: "Mean of the sum, plus the root of the summed squares of each part's distance from its mean",
    run: () => runEngine(design("standard", [["a", "compute", "compute.small", 1], ["b", "compute", "compute.small", 1]], [["a", "b"]], { rps: 125 })),
    // 40 + 40 = 80 ms; 80 + 40 × √2 × (ln 20 − 1) = 192.90 and 80 + 40 × √2 × (ln 100 − 1) = 283.94
    expect: { verdict: "FEASIBLE", cost: 72.08, worst: 80, p95: 192.9, p99: 283.94 },
  },
  {
    id: "X9-never-clears", title: "A queue whose reader is too slow even between peaks", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["app", "compute", "compute.small", 2], ["q", "message_queue", "queue", 1], ["w", "compute", "compute.small", 1]], [["app", "q"], ["q", "w"]], { rps: 300, readRatio: 0 })),
    // 300 messages a second reach a reader that handles 250, so the backlog only grows: the drain check fails, and the caller still
    // gets its answer in 20 ÷ (1 − 0.6) + 5 = 55 ms. 788.4 million messages × $0.40, and three services at $36.04.
    expect: { verdict: "INFEASIBLE", cost: 423.48, worst: 55, failed: ["drain"], lines: { "q.requests": 315.36 } },
  },
  {
    id: "X10-availability", title: "Availability of parts in one zone and in two", source: "Each part's service agreement, by hand",
    run: () => runEngine(design("standard", [["lb", "load_balancer", "lb.small", 1], ["app", "compute", "compute.small", 2, { azCount: 2 }], ["db", "relational_db", "sql.small", 1]], [["lb", "app"], ["app", "db"]], { rps: 100 })),
    // 0.9999 for the managed balancer, 1 − (1 − 0.995)² = 0.999975 for two copies in two zones, 0.995 for the single database: 0.99487563.
    // $22.27 + 2 × $36.04 + $59.45; 1 + 20 ÷ 0.8 + 5 ÷ 0.8 ms
    expect: { verdict: "FEASIBLE", cost: 153.8, worst: 32.25, availability: 0.994876 },
  },
  {
    id: "X11-calls-per-request", title: "Two calls to the database for each request, and one file in a hundred", source: "Price chart, by hand",
    run: () => { const a = design("standard", [["app", "compute", "compute.small", 1], ["db", "relational_db", "sql.small", 1], ["files", "object_storage", "objectstore", 1]], [["app", "db"], ["app", "files"]], { rps: 100, readRatio: 0.5 }); a.edges[0].ratio = 2; a.edges[1].ratio = 0.01; return runEngine(a); },
    // 100 requests a second × 2 = 200 at the database, 40% of the 500 it can take; × 0.01 = 1 at the store. $36.04 + $59.45 + 100 GB × $0.02;
    // 20 ÷ 0.6 ms in the service, then the slower of the two calls, the store's 20 ms
    expect: { verdict: "FEASIBLE", cost: 97.49, worst: 53.33, nodes: { app: { load: 100, us: 40 }, db: { load: 200, us: 40 }, files: { load: 1 } } },
  },
  {
    id: "X12-nosql-units", title: "NoSQL bills a 5 KB item as two reads or five writes (advanced)", source: "Price chart and AWS billing units, by hand",
    run: () => runEngine(design("advanced", [["app", "compute", "compute.small", 1], ["t", "nosql_db", "nosql", 1, { storageGb: 10 }]], [["app", "t"]], { rps: 100, avgPayloadKB: 5 })),
    // 210.24 million reads × 2 units of 4 KB = 420.48 million × $0.13; 52.56 million writes × 5 units of 1 KB = 262.8 million × $0.63;
    // 10 GB × $0.25; one service at $36.04. 20 ÷ 0.6 + 5 ms
    expect: { verdict: "FEASIBLE", cost: 258.76, worst: 38.33, lines: { "t.reads": 54.66, "t.writes": 165.56, "t.storage": 2.5 } },
  },
  {
    id: "X13-nosql-units-production", title: "The same at AWS's own prices, with logs and data sent out", source: AWS,
    run: () => runEngine(design("production", [["app", "compute", "compute.small", 1], ["t", "nosql_db", "nosql", 1, { storageGb: 10 }]], [["app", "t"]], { rps: 100, avgPayloadKB: 5 })),
    // 420.48 × $0.125 and 262.8 × $0.625; logs 262.8 million × 0.5 KB × $0.50; data out 210.24 million reads × 5 KB = 1,051.2 GB × $0.09
    expect: { verdict: "FEASIBLE", cost: 415.66, worst: 38.33, lines: { "t.reads": 52.56, "t.writes": 164.25, "app.logs": 65.7, "system.data_out": 94.61 } },
  },
  {
    id: "X14-measured-knee", title: "A service measured to double its latency at 60% load, at 60% load", source: "Definition of the measured knee, by hand",
    run: () => runEngine(design("production", [["app", "compute", "compute.small", 1, { observedLatency: { kneePct: 60 } }]], [], { rps: 150, avgPayloadKB: 1 })),
    // 150 of 250 a second is the knee, so the 20 ms double to 40 (the plain formula says 20 ÷ 0.4 = 50)
    expect: { verdict: "FEASIBLE", cost: 162.97, worst: 40, nodes: { app: { us: 60 } } },
  },
  {
    id: "X15-network", title: "A database whose network fills before its processor", source: "AWS baseline bandwidth of a db.t4g.medium, by hand",
    run: () => runEngine(design("production", [["db", "relational_db", "sql.small", 1, { storageGb: 100, multiAZ: false }]], [], { rps: 100, readRatio: 1, avgPayloadKB: 330, includeTransferOut: false })),
    // 100 × 330 KB × 8 = 0.264 Gbit/s against the 0.256 it sustains, while its processor is at 100 ÷ 500 = 20%
    expect: { verdict: "INFEASIBLE", cost: 58.95, worst: 6.25, failed: ["limits"], nodes: { db: { us: 20 } } },
  },
  {
    id: "X16-read-replicas", title: "Read copies of a database add half of what they could serve (advanced)", source: "Price chart and the stated efficiency, by hand",
    run: () => runEngine(design("advanced", [["db", "relational_db", "sql.small", 3, { storageGb: 100 }]], [], { rps: 700, readRatio: 1 })),
    // 500 + 2 × 1,500 × 0.5 = 2,000 reads a second, so 700 is 35%. $47.45 + 2 × $122.64 + 300 GB × $0.12
    // 5 ms, plus the wait in line for three copies at 35%: 10.24% (Erlang C) × 5 ÷ (3 × 0.65) × 1.25
    expect: { verdict: "FEASIBLE", cost: 328.73, worst: 5.33, nodes: { db: { load: 700, us: 35 } } },
  },
  {
    id: "X17-function-duration", title: "A function that runs for 300 ms: the time beyond 100 ms is billed", source: AWS,
    run: () => runEngine(design("production", [["fn", "serverless", "function", 1, { baseLatencyMs: 300 }]], [], { rps: 100, avgPayloadKB: 1 })),
    // 262.8 million calls × 0.2 s × 0.5 GB = 26.28 million GB-seconds × $0.0000166667 = $438.00. Calls × $1.03 = $270.68; logs 131.4 GB × $0.50;
    // data out 210.24 GB × $0.09
    expect: { verdict: "FEASIBLE", cost: 793.3, worst: 300, lines: { "fn.duration": 438, "fn.requests": 270.68, "fn.logs": 65.7, "system.data_out": 18.92 } },
  },
  {
    id: "X18-retries", title: "Losing one database copy, with nine in ten calls retried", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["app", "compute", "compute.small", 3], ["db", "relational_db", "sql.small", 2]], [["app", "db", { retryRate: 0.9 }]], { rps: 400 })),
    // two services still carry 400 of 500 (80%). One database gets 400 × 1.9 = 760 against 500 (152%); without the retries it would be at 80%.
    // 3 × $36.04 + $47.45 + $122.64 + 200 GB × $0.12
    // 20 ÷ (1 − 0.5333) + 5 ÷ (1 − 0.32) ms
    expect: { verdict: "FEASIBLE", cost: 302.21, worst: 50.21, resilient: false, nodes: { db: { us: 32 } } },
  },
  {
    id: "X19-two-caches", title: "Two caches that each take half of the reads", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["app", "compute", "compute.small", 2], ["c1", "cache", "cache.small", 1, { cacheHitRatio: 0.8, fronts: "db" }], ["c2", "cache", "cache.small", 1, { cacheHitRatio: 0.5, fronts: "db" }], ["db", "relational_db", "sql.small", 1]],
      [["app", "c1", { traffic: "read", ratio: 0.5 }], ["app", "c2", { traffic: "read", ratio: 0.5 }], ["app", "db"]], { rps: 400 })),
    // 320 reads: 160 to each cache; 1 − (½ × 0.8 + ½ × 0.5) = 35% of them, 112, go on to the database, with the 80 writes: 192 of 500
    // 20 ÷ 0.2 + 5 ÷ 0.616 ms; the two caches answer sooner
    expect: { verdict: "FEASIBLE", cost: 207.45, worst: 108.12, nodes: { c1: { load: 160 }, c2: { load: 160 }, db: { load: 192, us: 38.4 } } },
  },
  {
    id: "X20-entry-shares", title: "Two ways in that take three quarters and one quarter of the traffic", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["web", "load_balancer", "lb.small", 1, {}, undefined, 3], ["mobile", "load_balancer", "lb.small", 1, {}, undefined, 1], ["app", "compute", "compute.small", 2]], [["web", "app"], ["mobile", "app"]], { rps: 400 })),
    // $22.27 twice and $36.04 twice; 1 + 20 ÷ 0.2 ms
    expect: { verdict: "FEASIBLE", cost: 116.62, worst: 101, nodes: { web: { load: 300, us: 30 }, mobile: { load: 100, us: 10 }, app: { load: 400, us: 80 } } },
  },
  {
    id: "X21-cdn-data-once", title: "Data a CDN sends out is not billed again as the system's", source: AWS,
    run: () => runEngine(design("production", [["cdn", "cdn", "cdn", 1], ["app", "compute", "compute.small", 1]], [["cdn", "app"]], { rps: 100, readRatio: 1, avgPayloadKB: 10 })),
    // 2,628 GB × $0.085 and 262.8 million requests × $1.00 at the CDN; one service at $36.04 with 131.4 GB of logs × $0.50; nothing else is sent out
    // 20 ÷ 0.6 ms
    expect: { verdict: "FEASIBLE", cost: 587.92, worst: 33.33, lines: { "cdn.egress": 223.38, "cdn.requests": 262.8, "app.logs": 65.7, "system.data_out": 0 } },
  },
  {
    id: "X22-peaks-too-close", title: "A queue that empties between peaks, but not before the next one", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["app", "compute", "compute.small", 4], ["q", "message_queue", "queue", 1], ["w", "compute", "compute.small", 1]], [["app", "q"], ["q", "w", { mode: "async" }]],
      { rps: 200, readRatio: 0, peakMultiplier: 4, peakDurationMin: 60, peaksPerMonth: 200, completionWindowMin: 100_000 })),
    // the reader works at 95% of 250 = 237.5 a second. An hour at 800 leaves 562.5 × 3,600 = 2,025,000 messages, which take 2,025,000 ÷ 37.5 = 15 hours
    // to clear, and a peak comes every 730 ÷ 200 = 3.65 hours. 957.6 million messages × $0.40; four services for 200 hours and one for 530; the reader
    // the caller waits 20 ÷ 0.2 ms and the queue's 5
    expect: { verdict: "INFEASIBLE", cost: 484.74, worst: 105, failed: ["drain"], nodes: { w: { backlog: 2_025_000 } }, lines: { "q.requests": 383.04, "app.instances": 65.66 } },
  },
  {
    id: "X23-standby", title: "A database with a standby in a second zone (advanced)", source: "Price chart, by hand",
    run: () => runEngine(design("advanced", [["db", "relational_db", "sql.small", 1, { storageGb: 100, multiAZ: true }]], [], { rps: 100 })),
    // twice $47.45, and twice 100 GB × $0.12
    // 5 ÷ 0.8 ms
    expect: { verdict: "FEASIBLE", cost: 118.9, worst: 6.25, resilient: true, lines: { "db.instances": 94.9, "db.storage": 24 } },
  },
  {
    id: "X24-volume-bands", title: "Data sent out across three price bands", source: AWS,
    run: () => runEngine(design("production", [["app", "compute", "compute.small", 14]], [], { rps: 1500, readRatio: 1, avgPayloadKB: 20 })),
    // 3,942 million × 20 KB = 78,840 GB: 10,240 × $0.09, 40,960 × $0.085 and 27,640 × $0.07. 14 services at $36.04; 1,971 GB of logs × $0.50
    // 14 copies at 42.86% leave almost no wait in line: 20 ms and 0.01
    expect: { verdict: "FEASIBLE", cost: 7828.06, worst: 20.01, transfer: 6338, lines: { "system.data_out": 921.6, "system.data_out.band2": 3481.6, "system.data_out.band3": 1934.8 } },
  },
  {
    id: "X25-connections", title: "Ten services with 50 database connections each", source: "AWS connection limit of a db.t4g.medium, by hand",
    run: () => runEngine(design("production", [["app", "compute", "compute.small", 10, { dbConnections: 50 }], ["db", "relational_db", "sql.small", 1, { storageGb: 100, multiAZ: false }]], [["app", "db"]], { rps: 100 })),
    // 500 connections against 4 GB ÷ 9,531,392 bytes = 450
    // 20 ms in the services, which are at 4%, and 5 ÷ 0.8 in the database
    expect: { verdict: "INFEASIBLE", cost: 566, worst: 26.25, failed: ["limits"] },
  },
  {
    id: "X26-pooler", title: "The same behind a connection pooler", source: AWS,
    run: () => runEngine(design("production", [["app", "compute", "compute.small", 10, { dbConnections: 50 }], ["db", "relational_db", "sql.small", 1, { storageGb: 100, multiAZ: false, pooler: true }]], [["app", "db"]], { rps: 100 })),
    // 2 vCPUs × 730 h × $0.015 on top of X25
    expect: { verdict: "FEASIBLE", cost: 587.9, worst: 26.25, lines: { "db.pooler": 21.9 } },
  },
  {
    id: "X27-both-sides", title: "Two services that call each other across zones: each side of the transfer is billed", source: AWS,
    run: () => runEngine(design("production", [["a", "compute", "compute.small", 2], ["b", "compute", "compute.small", 2]], [["a", "b"]], { rps: 100, readRatio: 1, avgPayloadKB: 10 })),
    // 2,628 GB × ½ × 2 sides × $0.01; four services at $36.04; 131.4 GB of logs × $0.50 at each; 2,628 GB out × $0.09
    // 20 ms ÷ (1 − 0.2²) at each: two copies at 20%
    expect: { verdict: "FEASIBLE", cost: 538.36, worst: 41.67, lines: { "system.cross_zone": 26.28, "a.logs": 65.7, "b.logs": 65.7, "system.data_out": 236.52 } },
  },
  {
    id: "X28-worker-rate", title: "A worker that handles 100 messages a second, sent 150", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["app", "compute", "compute.small", 2], ["q", "message_queue", "queue", 1], ["w", "worker", "worker", 1, { consumerRatePerReplica: 100 }]], [["app", "q"], ["q", "w", { mode: "async" }]], { rps: 150, readRatio: 0 })),
    // 150 of 100 is 150%, so the queue never empties. 394.2 million messages × $0.40; two services at $36.04 and one worker at $72.08
    // 20 ÷ 0.7 ms and the queue's 5
    expect: { verdict: "INFEASIBLE", cost: 301.84, worst: 33.57, failed: ["drain"], nodes: { w: { load: 150, u: 150 } } },
  },
  {
    id: "X29-measured-knee", title: "A database measured to double its time at 40% load, at 70%", source: AWS,
    run: () => runEngine(design("production", [["db", "relational_db", "sql.small", 1, { storageGb: 100, multiAZ: false, observedLatency: { kneePct: 40 } }]], [], { rps: 350, readRatio: 1, avgPayloadKB: 1 })),
    // the formula doubles at 50%, so 40% is read as 50% and 70% as 50 + 30 × 50 ÷ 60 = 75%: 5 ÷ 0.25 ms
    // $47.45, 100 GB × $0.115, CPU credits (0.7 − 0.2) × 2 × 730 h × $0.075, and 919.8 GB out × $0.09
    expect: { verdict: "FEASIBLE", cost: 196.48, worst: 20, lines: { "db.cpu_credits": 54.75, "system.data_out": 82.78 } },
  },
  {
    id: "X30-workflow-steps", title: "A workflow of four steps, billed by the step", source: AWS,
    run: () => runEngine(design("production", [["a", "compute", "compute.small", 2], ["f", "workflow", "workflow", 1, { units: { steps: 4 } }]], [["a", "f"]], { rps: 10, readRatio: 0, avgPayloadKB: 1 })),
    // 26.28 million runs × 4 steps = 105,120 thousand × $0.025; two services at $36.04 and 13.14 GB of logs × $0.50
    expect: { verdict: "FEASIBLE", cost: 2706.65, worst: 70.01, lines: { "f.steps": 2628, "a.logs": 6.57 } },
  },
  {
    id: "X31-writes-through-a-cache", title: "A cache that reads and writes both pass through: it answers reads alone", source: "Price chart, by hand",
    run: () => runEngine(design("standard", [["lb", "load_balancer", "lb.small", 1], ["app", "compute", "compute.small", 3], ["c", "memory_cache", "cache.small", 1, { cacheHitRatio: 0.75 }], ["db", "relational_db", "sql.small", 1, { storageGb: 100 }]], [["lb", "app"], ["app", "c"], ["c", "db"]], { rps: 500, readRatio: 0.5 })),
    // the database gets 250 reads × 0.25 and all 250 writes: 312.5 of 500 is 62.5%. $22.27 + 3 × $36.04 + $37.96 + $47.45 + 100 GB × $0.12
    // 1 ms in the load balancer, then 20 ÷ (1 − 2/3), 1 ÷ 0.95 and 5 ÷ 0.375 ms
    expect: { verdict: "FEASIBLE", cost: 227.8, worst: 75.39, nodes: { c: { load: 500, u: 5 }, db: { load: 312.5, u: 62.5 } } },
  },
  {
    id: "X32-function-concurrency", title: "Functions of 300 ms at 4,000 a second: 1,200 run at once, over the quota of 1,000", source: AWS,
    run: () => runEngine(design("production", [["fn", "serverless", "function", 1, { baseLatencyMs: 300 }]], [], { rps: 4000, avgPayloadKB: 1 })),
    // X17 with forty times the traffic: $438.00, $270.68 and $65.70 × 40, and 8,409.6 GB out × $0.09
    expect: { verdict: "INFEASIBLE", failed: ["limits"], cost: 31732.26, worst: 300, lines: { "fn.duration": 17520.04, "fn.requests": 10827.36, "fn.logs": 2628, "system.data_out": 756.86 } },
  },
  {
    id: "X33-three-years", title: "X1 with a three-year commitment for the service and the database", source: AWS,
    run: () => runEngine(design("production", [three[0], ["app", "compute", "compute.small", 2, {}, "sp_3y"], ["db", "relational_db", "sql.small", 1, { storageGb: 100 }, "sp_3y"]], links, {})),
    // 45% off: $72.08 × 0.55 = $39.64, and $47.45 × 0.55 = $26.10 for the database and for its standby. The rest as in X1
    expect: { verdict: "FEASIBLE", cost: 463.27, worst: 33.14, lines: { "app.instances": 39.64, "db.instances": 26.1, "db.standby": 26.1 } },
  },
  {
    id: "X34-credits-of-the-primary", title: "CPU credits of a database with a read copy: the copy is of a size that is never short of them", source: AWS,
    run: () => runEngine(design("production", [["db", "relational_db", "sql.small", 2, { storageGb: 100, multiAZ: false }]], [], { rps: 400, readRatio: 0, avgPayloadKB: 1 })),
    // only the primary writes: 400 of 500 is 80%, so (0.8 − 0.2) × 2 × 730 h × $0.075 for that one machine
    // $47.45, the copy at $122.64 and 2 × 100 GB × $0.115; 5 ÷ (1 − 0.8) ms
    expect: { verdict: "INFEASIBLE", failed: ["capacity"], cost: 258.79, worst: 25, lines: { "db.cpu_credits": 65.7 } },
  },
  {
    id: "X35-new-connections", title: "A load balancer with many small requests: new connections set its capacity units", source: AWS,
    run: () => runEngine(design("production", [["lb", "load_balancer", "lb.small", 1], ["app", "compute", "compute.small", 6]], [["lb", "app"]], { rps: 1000, readRatio: 0, avgPayloadKB: 0.1 })),
    // 0.36 GB an hour, and 1,000 ÷ 10 requests a connection ÷ 25 = 4 units, which is more: 4 × 730 h × $0.008
    // $16.43 for its hours, six services at $36.04 and 1,314 GB of logs × $0.50
    // 1 ms, then 20 and the wait in line for six copies at two thirds: 28.48% (Erlang C) × 20 ÷ (6 × 1/3)
    expect: { verdict: "FEASIBLE", cost: 913.03, worst: 23.85, lines: { "lb.capacity_units": 23.36, "lb.hours": 16.43 } },
  },
  {
    id: "X36-advanced-commitment", title: "Advanced profile: a one-year commitment for a service and its database", source: "Price chart × the stated 0.64, by hand",
    run: () => runEngine(design("advanced", [["app", "compute", "compute.small", 2, {}, "ri_1y"], ["db", "relational_db", "sql.small", 1, { storageGb: 100 }, "ri_1y"]], [["app", "db"]], {})),
    // $72.08 × 0.64 = $46.13, $47.45 × 0.64 = $30.37, and 100 GB × $0.12, which no commitment lowers
    // app: 40% of two copies, 22.86% wait (Erlang C) × 20 ÷ (2 × 0.6) = 3.81 on top of 20 ms. Database: 5 ÷ (1 − 0.4) = 8.33
    expect: { verdict: "FEASIBLE", cost: 88.5, worst: 32.14, lines: { "app.instances": 46.13, "db.instances": 30.37, "db.storage": 12 } },
  },
  {
    id: "X37-network-across-copies", title: "X15 with a read copy: the two share what is sent, so the network no longer fills", source: "AWS baseline bandwidth of a db.t4g.medium, by hand",
    run: () => runEngine(design("production", [["db", "relational_db", "sql.small", 2, { storageGb: 100, multiAZ: false }]], [], { rps: 100, readRatio: 1, avgPayloadKB: 330, includeTransferOut: false })),
    // 0.264 Gbit/s over two copies is 0.132 each, against the 0.256 one sustains. Reads: 100 of 500 + 1,500 × 0.5 = 8%
    // $47.45, the copy at $122.64 and 2 × 100 GB × $0.115. 5 ms, plus 1.19% (Erlang C) × 5 ÷ (2 × 0.92) × 1.25
    expect: { verdict: "FEASIBLE", cost: 193.09, worst: 5.04, nodes: { db: { us: 8 } } },
  },
];
