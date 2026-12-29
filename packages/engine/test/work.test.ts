// A request as a mix of operations, a measured knee and measured percentiles. Expected values are worked out by hand.
import { describe, expect, it } from "vitest";
import { REGISTRY, getPrice, vcpusOf } from "@systemcraft/knowledge";
import type { Architecture, NodeConfig } from "@systemcraft/shared";
import { runEngine, sampleW1, size } from "../src/index";

const w1 = (cfg: Record<string, NodeConfig> = {}, profile: Architecture["profile"] = "production"): Architecture => {
  const a = sampleW1(); a.profile = profile;
  for (const [id, c] of Object.entries(cfg)) Object.assign(a.nodes.find((n) => n.id === id)!.config, c);
  return a;
};
const node = (a: Architecture, id: string) => runEngine(a).nodes.find((n) => n.nodeId === id)!;

describe("what one request does", () => {
  it("sets the capacity from the CPU time: 1 vCPU ÷ 10 ms = 100 a second", () => {
    // W1: 1,000 requests a second on 5 copies of 1 vCPU, so 2 ms each is 1,000 × 2 ÷ 5,000 = 40%
    expect(node(w1({ api1: { work: { cpuMs: 2 } } }), "api1").utilisation!.value).toBe(40);
    expect(node(w1({ api1: { work: { cpuMs: 10 } } }), "api1").utilisation!.value).toBe(200);
  });
  it("adds up reads and writes on a database", () => {
    // 400 requests a second reach it; 10 reads + 1 write + 0.5 ms = 0.463 + 0.463 + 0.5 = 1.426 ms; × 400 ÷ 2,000 ms = 28.52%
    const db = node(w1({ db1: { work: { reads: 10, writes: 1, cpuMs: 0.5 } } }), "db1");
    expect(db.totalRps.value).toBe(400); expect(db.utilisation!.value).toBeCloseTo(28.52, 2);
  });
  it("a measured capacity goes first, and the other profiles ignore it", () => {
    expect(node(w1({ api1: { work: { cpuMs: 10 }, measured: { rps: 1000, tier: "compute.small" } } }), "api1").utilisation!.value).toBe(20);
    expect(runEngine(w1({ api1: { work: { cpuMs: 10 } } }, "standard")).monthlyCost.value).toBe(322.15);
    expect(node(w1({ api1: { work: { cpuMs: 10 } } }, "standard"), "api1").utilisation!.value).toBe(80);
  });
  it("the Sizer uses it: 1,000 a second at 10 ms and 70% needs 15 vCPU", () => {
    const n = size(w1({ api1: { work: { cpuMs: 10 } } }), { mode: "optimise" }).architecture!.nodes.find((x) => x.id === "api1")!;
    expect(vcpusOf(getPrice(n.tier.instanceSize.replace("_", "."))!.size)! * n.tier.replicas).toBeGreaterThanOrEqual(15);
  });
  it("refuses nonsense, and every size of a type it applies to names its vCPUs", () => {
    for (const bad of [{ cpuMs: -1 }, { reads: "x" }, [], 5] as never[]) expect(runEngine(w1({ api1: { work: bad } })).verdict).toBe("INVALID");
    for (const id of ["compute", "virtual_machine", "relational_db", "document_db"]) for (const t of REGISTRY.find((x) => x.id === id)!.tiers) expect([t, vcpusOf(getPrice(t)!.size)]).toEqual([t, expect.any(Number)]);
  });
});

describe("latency as it was measured", () => {
  const one = (): Architecture => ({ ...w1(), nodes: [{ id: "api1", type: "compute", tier: { instanceSize: "compute.small", replicas: 1 }, config: { baseLatencyMs: 20, measured: { rps: 100, tier: "compute.small" } } }], edges: [], workload: { ...sampleW1().workload, rps: 60 } });
  const lat = (rps: number, seen?: NodeConfig["observedLatency"]) => { const a = one(); a.workload.rps = rps; if (seen) a.nodes[0].config.observedLatency = seen; return runEngine(a).latency; };
  it("doubles at the measured knee instead of at 50% load", () => {
    expect(lat(50).mean.value).toBe(40); // one copy: 20 ÷ (1 − 0.5)
    expect(lat(60, { kneePct: 60 }).mean.value).toBe(40);
    expect(lat(30, { kneePct: 60 }).mean.value).toBeCloseTo(26.67, 2); // half way to the knee reads the formula at 25%
    expect(lat(80, { kneePct: 60 }).mean.value).toBe(80); // half way from the knee to 100% reads it at 75%
  });
  it("still has no figure at 100%, and rises with load throughout", () => {
    expect(lat(100, { kneePct: 60 }).mean.state).toBe("SATURATED");
    const ms = [10, 30, 50, 59, 61, 70, 90, 99].map((r) => lat(r, { kneePct: 60 }).mean.value!);
    expect(ms).toEqual([...ms].sort((a, b) => a - b));
  });
  it("uses measured percentiles, and the exponential ones where there are none", () => {
    const usual = lat(50), seen = lat(50, { p99: 9 });
    expect(usual.p99.value).toBeCloseTo(40 * Math.log(100), 1);
    expect(seen.p99.value).toBe(360); expect(seen.p95.value).toBe(usual.p95.value);
  });
});
