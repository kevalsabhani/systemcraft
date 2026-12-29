// The production profile: every charge below is worked out by hand from AWS's rules, not read back from the engine.
import { describe, it, expect } from "vitest";
import { AWS_PRICE_ROWS, BASE_PRICE_BOOK, PRODUCTION_TYPES, BURSTABLE, EGRESS_BANDS, CDN_BANDS, REGISTRY, getPrice, priceFor, priceRowUrl } from "@systemcraft/knowledge";
import type { Architecture } from "@systemcraft/shared";
import { SAMPLES, runEngine, size, sampleW1, applyMutation, modelVersion, clone } from "../src";

/** Load balancer, two tasks, one small database with 100 GB: 200 req/s, 80% reads, 4 KB, no peak. */
function threeTier(edit: (a: Architecture) => void = () => {}): Architecture {
  const w1 = sampleW1();
  const a = {
    id: "three-tier", name: "Three tiers", profile: "production", priceBookVersion: w1.priceBookVersion, capacityModelVersion: w1.capacityModelVersion,
    nodes: [
      { id: "lb", type: "load_balancer", tier: { instanceSize: "lb.small", replicas: 1 }, config: {} },
      { id: "app", type: "compute", tier: { instanceSize: "compute.small", replicas: 2 }, config: {} },
      { id: "db", type: "relational_db", tier: { instanceSize: "sql.small", replicas: 1 }, config: { storageGb: 100 } },
    ],
    edges: [{ from: "lb", to: "app", mode: "sync" }, { from: "app", to: "db", mode: "sync" }],
    workload: { rps: 200, readRatio: 0.8, avgPayloadKB: 4 },
    constraints: { budgetMonthlyUSD: null, maxLatencyMs: null },
  } as unknown as Architecture;
  edit(a);
  return a;
}
const costs = (a: Architecture) => {
  const r = runEngine(a);
  if (r.verdict === "INVALID") throw new Error(r.issues.map((i) => i.message).join(" "));
  return Object.fromEntries(r.costLines.map((l) => [l.id, l.cost.value]));
};

describe("production profile: each charge by hand", () => {
  // 200 req/s × 2,628,000 = 525.6 million requests a month
  const c = costs(threeTier());
  it("data sent out: 420.48M reads × 4 KB = 1,681.92 GB × $0.09", () => expect(c["system.data_out"]).toBe(151.37));
  it("load balancer: 730 h × $0.0225, plus 2.88 LCU (2.88 GB an hour) × 730 × $0.008", () => {
    expect(c["lb.hours"]).toBe(16.43);
    expect(c["lb.capacity_units"]).toBe(16.82);
    expect(c["lb.instances"]).toBeUndefined();
  });
  it("logs: 525.6M × 0.5 KB = 262.8 GB × $0.50", () => expect(c["app.logs"]).toBe(131.4));
  it("between zones: 2,102.4 GB to the database, half crossing, one billed side × $0.01", () => expect(c["system.cross_zone"]).toBe(10.51));
  it("database standby: a second instance and a second 100 GB × $0.115", () => {
    expect(c["db.instances"]).toBe(47.45);
    expect(c["db.standby"]).toBe(47.45);
    expect(c["db.storage"]).toBe(11.5);
    expect(c["db.standby_storage"]).toBe(11.5);
  });
  it("CPU credits: at 40% use, (0.4 − 0.2) × 2 vCPU × 730 h × $0.075", () => expect(c["db.cpu_credits"]).toBe(21.9));
  it("no CPU credits below the baseline", () => expect(costs(threeTier((a) => { a.workload.rps = 90; }))["db.cpu_credits"]).toBeUndefined());
  it("small payloads: new connections set the LCUs (200 ÷ 10 ÷ 25 = 0.8, against 0.36 by bytes at 0.5 KB)", () =>
    expect(costs(threeTier((a) => { a.workload.avgPayloadKB = 0.5; }))["lb.capacity_units"]).toBe(4.67));
  it("volume bands: 13,455.36 GB = 10,240 × $0.09 + 3,215.36 × $0.085", () => {
    const v = costs(threeTier((a) => { a.workload.avgPayloadKB = 32; }));
    expect(v["system.data_out"]).toBe(921.6);
    expect(v["system.data_out.band2"]).toBe(273.31);
  });
});

it("load balancer at a 4x peak: 2.88 LCU for 726 h and 11.52 for 4 h = 2,136.96 LCU-hours x $0.008", () =>
  expect(costs(threeTier((a) => { a.workload.peakMultiplier = 4; }))["lb.capacity_units"]).toBe(17.1));

describe("production profile: settings", () => {
  it("each charge can be switched off or set", () => {
    const c = costs(threeTier((a) => {
      a.workload.includeTransferOut = false;
      a.workload.logKbPerRequest = 0;
      a.nodes[2].config.multiAZ = false;
      a.edges[1].locality = "same_az";
    }));
    for (const id of ["system.data_out", "db.standby", "db.standby_storage", "system.cross_zone"]) expect(c[id], id).toBeUndefined();
    expect(c["app.logs"]).toBe(0);
  });
  it("says when the log volume is assumed, and refuses an impossible one", () => {
    expect(runEngine(threeTier()).issues.some((i) => i.code === "LOG_VOLUME_ASSUMED")).toBe(true);
    const set = applyMutation(threeTier(), { kind: "set_workload", key: "logKbPerRequest", value: 2 });
    expect(set.ok && costs(set.arch)["app.logs"]).toBe(525.6);
    for (const bad of [-1, Number.NaN, 5000]) expect(runEngine(threeTier((a) => { a.workload.logKbPerRequest = bad; })).verdict).toBe("INVALID");
  });
  it("a standby is redundancy as well as cost; without it the database is a single point of failure", () => {
    expect(runEngine(threeTier()).reliability.spofNodeIds).not.toContain("db");
    expect(runEngine(threeTier((a) => { a.nodes[2].config.multiAZ = false; })).reliability.spofNodeIds).toContain("db");
  });
  it("a cache with one node gets a second; with two it does not", () => {
    const w1 = (n: number) => { const a = sampleW1(); a.profile = "production"; a.nodes.find((x) => x.id === "cache1")!.tier.replicas = n; return costs(a); };
    expect(w1(1)["cache1.standby"]).toBe(37.96);
    expect(w1(2)["cache1.standby"]).toBeUndefined();
  });
});

describe("production profile: consistency", () => {
  const edits: Record<string, (a: Architecture) => void> = {
    base: () => {}, peak: (a) => { a.workload.peakMultiplier = 4; }, always: (a) => { a.workload.peakMultiplier = 4; a.workload.peakProvisioning = "always"; },
    big: (a) => { a.workload.avgPayloadKB = 200; }, single: (a) => { for (const n of a.nodes) n.config = { ...n.config, multiAZ: false }; },
  };
  for (const s of SAMPLES) for (const [name, edit] of Object.entries(edits)) {
    it(`${s.id}, ${name}: lines add up to the total, and the Sizer's cost is the engine's`, () => {
      const a = s.build(); a.profile = "production"; edit(a);
      const r = runEngine(a);
      expect(r.selfChecks.costsSum).toBe(true);
      const mode = a.workload.peakProvisioning === "always" ? "costAlways" : "costDuringPeak";
      expect(r.costLines.reduce((t, l) => t + Math.round(l[mode] * 100), 0)).toBe(Math.round(r.monthlyCost.value! * 100));
      const z = size(a, { mode: "optimise" });
      if (z.architecture && z.cost !== null) expect(runEngine(z.architecture).monthlyCost.value).toBe(z.cost);
      const pinned = size(a, { mode: "optimise" }).lowerBound;
      if (pinned !== null && r.feasibility.utilisationOk && r.feasibility.drainOk) expect(pinned).toBeLessThanOrEqual(r.monthlyCost.value!);
    });
  }
  it("bills bytes a CDN serves once, on the CDN", () => {
    const a = threeTier((x) => {
      x.nodes.unshift({ id: "cdn", type: "cdn", tier: { instanceSize: REGISTRY.find((t) => t.id === "cdn")!.tiers[0], replicas: 1 }, config: { cacheHitRatio: 0.5 } } as never);
      x.edges.unshift({ from: "cdn", to: "lb", mode: "sync" } as never);
    });
    const r = runEngine(a);
    expect(r.verdict).not.toBe("INVALID");
    expect(r.transfer!.gb.value).toBe(0);
    expect(r.costLines.filter((l) => l.nodeId === "cdn").map((l) => l.priceId)).toEqual(["cdn.1", "cdn.request"]);
  });
  it("every line links to an AWS page", () => {
    for (const s of SAMPLES) { const a = s.build(); a.profile = "production"; for (const l of runEngine(a).costLines) expect(l.cost.sourceUrl, l.id).toMatch(/^https:\/\/aws\.amazon\.com\//); }
  });
  it("names its price list, and has its own model version", () => {
    const r = runEngine(threeTier());
    expect(r.priceBookVersion).toContain("aws-us-east-1-");
    expect(r.modelVersion).toBe(modelVersion("production"));
    expect(modelVersion("production")).not.toBe(modelVersion());
  });
});

describe("the scored profiles never see production data", () => {
  it("prices: only the production profile reads the AWS rows", () => {
    for (const r of AWS_PRICE_ROWS) { expect(priceFor(r.id, "standard")).toBe(getPrice(r.id)); expect(priceFor(r.id, "advanced")).toBe(getPrice(r.id)); expect(priceFor(r.id, "production")).toBe(r); }
    expect(BASE_PRICE_BOOK.version).toBe("organizer-v1");
  });
  it("W1 stays at $322.15 and 127.09 ms, also when production settings are present", () => {
    const a = clone(sampleW1());
    a.workload.logKbPerRequest = 5;
    const r = runEngine(a);
    expect([r.verdict, r.monthlyCost.value, r.latency.mean.value]).toEqual(["FEASIBLE", 322.15, 127.09]);
    expect(r.crossZone).toBeUndefined();
  });
});

describe("production data is complete", () => {
  it("every type and price it names exists", () => {
    const types = new Set(REGISTRY.map((t) => t.id));
    for (const [id, t] of Object.entries(PRODUCTION_TYPES)) {
      expect(types.has(id), id).toBe(true);
      for (const r of t.requests ?? []) expect(priceFor(r.priceKey, "production"), r.priceKey).toBeDefined();
    }
    for (const [tier, b] of Object.entries(BURSTABLE)) { expect(getPrice(tier), tier).toBeDefined(); expect(priceFor(b.priceKey, "production"), b.priceKey).toBeDefined(); }
    for (const b of [...EGRESS_BANDS, ...CDN_BANDS]) expect(priceFor(b.priceKey, "production"), b.priceKey).toBeDefined();
    for (const r of AWS_PRICE_ROWS) expect(priceRowUrl(r.id), r.id).toMatch(/^https:\/\/aws\.amazon\.com\//);
  });
});
