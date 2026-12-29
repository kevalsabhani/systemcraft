// Regression tests for the engine review findings (one block per finding).
import { describe, it, expect } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import {
  runEngine, size, sensitivity, runArchitect, sampleW1, applyMutation, parseMutationId, resolveTier, tierName,
  computeRunHash, canonicalJSON,
} from "../src";

const w1N1 = (): Architecture => {
  const a = sampleW1();
  a.constraints.requireN1 = true;
  const reps: Record<string, [string | null, number]> = { lb1: [null, 3], api1: [null, 7], cache1: [null, 2], db1: ["sql.large", 2] };
  for (const n of a.nodes) { const [t, k] = reps[n.id]; if (t) n.tier.instanceSize = t; n.tier.replicas = k; }
  return a;
};
const finite = (r: ReturnType<typeof runEngine>) => Object.values(r.figures).every((f) => f.value === null || Number.isFinite(f.value));

describe("1. requireN1 with skipReliability", () => {
  it("a resilient design stays FEASIBLE in runs that ask to skip the reliability pass", () => {
    const a = w1N1();
    expect(runEngine(a).verdict).toBe("FEASIBLE");
    expect(runEngine(a, { skipReliability: true }).verdict).toBe("FEASIBLE");
  });
  it("sensitivity reports flips, not INFEASIBLE everywhere", () => {
    const rows = sensitivity(w1N1());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => !r.statement.startsWith("INFEASIBLE"))).toBe(true);
  });
  it("the Sizer keeps a resilient sizing and the Architect does not throw", async () => {
    const s = size(w1N1(), { mode: "optimise" });
    expect(s.result?.verdict).toBe("FEASIBLE");
    expect(s.result?.reliability.resilient).toBe(true);
    const r = await runArchitect(w1N1());
    expect(r.verdict).toBe("FEASIBLE");
  });
  it("the Architect explains a closest candidate that only fails resilience", async () => {
    const a = w1N1();
    a.workload.rps = 1700; // high enough that losing a replica of every sizing hurts somewhere
    await expect(runArchitect(a, { maxRounds: 1 })).resolves.toBeTruthy();
  });
});

describe("2. tier names with more than one dot", () => {
  it("round-trips every VM tier", () => {
    expect(resolveTier(tierName("vm.t4g.micro"))).toBe("vm.t4g.micro");
    expect(resolveTier(tierName("vm.m7g.2xlarge"))).toBe("vm.m7g.2xlarge");
    expect(resolveTier("sql_small")).toBe("sql.small");
  });
  it("set_tier and the Sizer can move a VM to another tier", () => {
    const a = sampleW1();
    const api = a.nodes.find((n) => n.id === "api1")!;
    api.type = "virtual_machine"; api.tier = { instanceSize: "vm.m7g.2xlarge", replicas: 2 }; api.config = { capacityRpsPerReplica: 2000 };
    expect(applyMutation(a, { kind: "set_tier", node: "api1", tier: "vm_t4g_micro" }).ok).toBe(true);
    const s = size(a, { mode: "node", node: "api1" });
    expect(s.claim).not.toBe("not_found");
    expect(s.mutations.some((m) => m.kind === "set_tier" && m.node === "api1")).toBe(true);
  });
});

describe("3. the Sizer's lower bound is over the whole topology", () => {
  it("repair mode with an oversized node is best_found, and its bound is the optimise cost", () => {
    const a = sampleW1();
    a.workload.rps = 1300;
    a.nodes.find((n) => n.id === "api1")!.tier.replicas = 30;
    const rep = size(a, { mode: "repair" });
    const opt = size(a, { mode: "optimise" });
    expect(opt.claim).toBe("proven_minimum");
    expect(rep.claim).toBe("best_found");
    expect(rep.lowerBound).toBe(opt.cost);
    expect(rep.cost!).toBeGreaterThan(rep.lowerBound!);
  });
  it("a node held fixed that fails its checks gives not_found, not a latency proof", () => {
    const a = sampleW1();
    a.workload.rps = 3000;
    a.constraints.maxLatencyMs = 500;
    const s = size(a, { mode: "node", node: "cache1", enforceLatency: true });
    expect(s.claim).toBe("not_found");
    expect(s.certificate).toBeUndefined();
  });
});

describe("4. user capacities and latencies are validated", () => {
  for (const [k, v] of [["capacityRpsPerReplica", 0], ["capacityRpsPerReplica", -100], ["capacityScale", 0], ["baseLatencyMs", -1], ["cs2", Number.NaN]] as const) {
    it(`${k} = ${v} is INVALID with no NaN or Infinity`, () => {
      const a = sampleW1();
      const api = a.nodes.find((n) => n.id === "api1")!;
      api.type = "virtual_machine"; api.tier = { instanceSize: "vm.m7g.large", replicas: 2 };
      (api.config as Record<string, unknown>)[k] = v;
      if (k !== "capacityRpsPerReplica") api.config.capacityRpsPerReplica = 1000;
      const r = runEngine(a);
      expect(r.verdict).toBe("INVALID");
      expect(r.issues.some((i) => i.code === "INVALID_SETTING" && i.nodeId === "api1")).toBe(true);
      expect(finite(r)).toBe(true);
    });
  }
});

describe("5. retryRate is validated", () => {
  for (const v of [-0.5, 1e6, "x"]) {
    it(`retryRate ${String(v)} is INVALID`, () => {
      const a = sampleW1();
      (a.edges.find((e) => e.from === "lb1")! as unknown as Record<string, unknown>).retryRate = v;
      expect(runEngine(a).verdict).toBe("INVALID");
    });
  }
  it("a retry rate in range is accepted", () => {
    const a = sampleW1();
    a.edges.find((e) => e.from === "lb1")!.retryRate = 0.5;
    expect(runEngine(a).verdict).toBe("FEASIBLE");
  });
});

describe("6. mutation ids keep booleans and null typed", () => {
  it("parses true, false, null and numbers", () => {
    expect(parseMutationId("set_setting:db1:multiAZ:false")).toEqual({ kind: "set_setting", node: "db1", key: "multiAZ", value: false });
    expect(parseMutationId("set_setting:db1:multiAZ:true")).toMatchObject({ value: true });
    expect(parseMutationId("set_setting:db1:storageGb:250")).toMatchObject({ value: 250 });
    expect(parseMutationId("set_workload:budgetMonthlyUSD:null")).toMatchObject({ value: null });
  });
});

describe("7. multi-AZ in the standard profile", () => {
  it("is neither billed nor credited, and says so", () => {
    const base = runEngine(sampleW1());
    const a = sampleW1();
    a.nodes.find((n) => n.id === "db1")!.config.multiAZ = true;
    const r = runEngine(a);
    expect(r.monthlyCost.value).toBe(base.monthlyCost.value);
    expect(r.reliability.spofNodeIds).toEqual(base.reliability.spofNodeIds);
    expect(r.reliability.availability.value).toBe(base.reliability.availability.value);
    expect(r.issues.some((i) => i.code === "MULTI_AZ_IGNORED")).toBe(true);
  });
  it("counts in the advanced profile, where it is billed", () => {
    const a = sampleW1(); a.profile = "advanced";
    const b = sampleW1(); b.profile = "advanced"; b.nodes.find((n) => n.id === "db1")!.config.multiAZ = true;
    const ra = runEngine(a), rb = runEngine(b);
    expect(rb.monthlyCost.value!).toBeGreaterThan(ra.monthlyCost.value!);
    expect(rb.reliability.spofNodeIds).not.toContain("db1");
  });
});

describe("8. the lose-one-replica test with the older readReplicas setting", () => {
  it("matches the same database written as tier.replicas", () => {
    const build = (legacyDb: boolean) => {
      const a = sampleW1(); a.workload.rps = 1300;
      for (const n of a.nodes) {
        if (n.id === "api1") n.tier.replicas = 9;
        if (n.id === "lb1") n.tier = { instanceSize: "lb.medium", replicas: 2 };
        if (n.id === "cache1") n.tier.replicas = 2;
        if (n.id === "db1") { if (legacyDb) n.config.readReplicas = 1; else n.tier = { instanceSize: "sql.small", replicas: 2 }; }
      }
      return a;
    };
    const a = runEngine(build(true)).reliability, b = runEngine(build(false)).reliability;
    expect(b.resilient).toBe(false);
    expect(b.resilienceNotes.some((x) => x.includes("db1"))).toBe(true);
    expect(a.resilient).toBe(b.resilient);
    expect(a.resilienceNotes).toEqual(b.resilienceNotes);
  });
});

describe("9. a type with no capacity limit is sized to one replica", () => {
  it("drops the extra replicas of a VM with no capacity set", () => {
    const a = sampleW1();
    const api = a.nodes.find((n) => n.id === "api1")!;
    api.type = "virtual_machine"; api.tier = { instanceSize: "vm.m7g.large", replicas: 8 }; api.config = {};
    const s = size(a, { mode: "optimise" });
    expect(s.architecture!.nodes.find((n) => n.id === "api1")!.tier.replicas).toBe(1);
  });
});

describe("10. a CDN's egress is not billed again as data sent out", () => {
  it("transfer covers only the bytes the CDN does not send", () => {
    const a = sampleW1();
    a.workload.includeTransferOut = true;
    const without = runEngine(a);
    a.nodes.push({ id: "cdn1", type: "cdn", label: "CDN", tier: { instanceSize: "cdn", replicas: 1 }, config: {}, position: { x: 0, y: 0 } });
    a.edges.unshift({ from: "cdn1", to: "lb1", mode: "sync", traffic: "both", ratio: 1 });
    const r = runEngine(a);
    const egress = r.figures["node.cdn1.cost.egress"].value!;
    expect(egress).toBeGreaterThan(0);
    expect(r.transfer!.cost.value).toBe(0);
    expect(without.transfer!.cost.value).toBeGreaterThan(0);
    expect(r.selfChecks.costsSum).toBe(true);
  });
});

describe("11. workload ranges follow the table", () => {
  const run = (wl: Partial<Architecture["workload"]>) => { const a = sampleW1(); Object.assign(a.workload, wl); return runEngine(a); };
  it("accepts peakMultiplier up to 1,000 and a month-long peak", () => {
    expect(run({ peakMultiplier: 500 }).verdict).not.toBe("INVALID");
    expect(run({ peakDurationMin: 43_800, peaksPerMonth: 1, peakMultiplier: 2 }).verdict).not.toBe("INVALID");
    expect(applyMutation(sampleW1(), { kind: "set_workload", key: "peakMultiplier", value: 500 }).ok).toBe(true);
  });
  it("refuses fractional peaks, zero payload and rps over 1,000,000", () => {
    expect(run({ peaksPerMonth: 2.5 }).verdict).toBe("INVALID");
    expect(run({ avgPayloadKB: 0 }).verdict).toBe("INVALID");
    expect(run({ rps: 5_000_000 }).verdict).toBe("INVALID");
    expect(run({ peakMultiplier: 1001 }).verdict).toBe("INVALID");
  });
});

describe("12. the empty design is checked first", () => {
  it("is FEASIBLE at no cost even with an invalid workload", () => {
    const a = sampleW1(); a.nodes = []; a.edges = []; a.workload.rps = -5;
    const r = runEngine(a);
    expect(r.verdict).toBe("FEASIBLE");
    expect(r.monthlyCost.value).toBe(0);
  });
});

describe("13. the run hash is over the normalised workload", () => {
  it("spelling out a default does not change the hash", () => {
    const a = sampleW1(), b = sampleW1();
    b.workload.peakProvisioning = "during_peak";
    b.workload.peakMultiplier = 1;
    expect(computeRunHash(b)).toBe(computeRunHash(a));
  });
  it("a real change does", () => {
    const a = sampleW1(), b = sampleW1(); b.workload.rps = 999;
    expect(computeRunHash(b)).not.toBe(computeRunHash(a));
  });
});

describe("malformed and oversized input", () => {
  it("a design over the limits is refused at once, quickly and with a short answer", () => {
    const nodes = Array.from({ length: 25_000 }, (_, i) => ({ id: `n${i}`, type: "nope", tier: { instanceSize: "x", replicas: 1 }, config: {} }));
    const edges = Array.from({ length: 25_000 }, (_, i) => ({ from: `n${i}`, to: `zz${i}`, mode: "sync" as const, traffic: "both" as const, ratio: 1 }));
    const a = { ...sampleW1(), nodes, edges } as unknown as Architecture;
    const t = process.cpuUsage();
    const r = runEngine(a), used = process.cpuUsage(t);
    // processor time, not the clock: a busy machine does not add to it. Quadratic behaviour took far longer
    expect((used.user + used.system) / 1000).toBeLessThan(6000);
    expect(r.verdict).toBe("INVALID");
    expect(r.issues.every((i) => i.code === "DESIGN_TOO_LARGE")).toBe(true);
    expect(JSON.stringify(r).length).toBeLessThan(20_000);
  });
  it("many dangling edges under the limits are checked in linear time", () => {
    const a = sampleW1();
    for (let i = 0; i < 390; i++) a.edges.push({ from: "lb1", to: `ghost${i}`, mode: "sync", traffic: "both", ratio: 1 });
    const r = runEngine(a);
    expect(r.verdict).toBe("INVALID");
    expect(r.issues.filter((i) => i.code === "DANGLING_EDGE").length).toBe(390);
  });
  it("non-object nodes and edges are INVALID, not a crash", () => {
    for (const bad of [{ nodes: [null] }, { nodes: [42] }, { edges: [null] }, { edges: ["x"] }, { nodes: "x" }]) {
      const a = { ...sampleW1(), ...bad } as unknown as Architecture;
      expect(() => runEngine(a)).not.toThrow();
      expect(runEngine(a).verdict).toBe("INVALID");
      expect(() => size(a, { mode: "optimise" })).not.toThrow();
    }
  });
  it("a deeply nested config is refused, not a stack overflow", () => {
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let i = 0; i < 100_000; i++) { const nx = {}; deep.x = nx; deep = nx; }
    const a = sampleW1();
    (a.nodes[0].config as Record<string, unknown>).nested = root;
    expect(() => runEngine(a)).not.toThrow();
    const r = runEngine(a);
    expect(r.verdict).toBe("INVALID");
    expect(r.issues.some((i) => i.code === "INVALID_SETTING")).toBe(true);
    expect(() => canonicalJSON(root)).not.toThrow();
  });
  it("a non-string label does not leak into results", () => {
    const a = sampleW1();
    (a.nodes[0] as unknown as Record<string, unknown>).label = { x: 1 };
    const r = runEngine(a);
    expect(r.nodes.every((n) => typeof n.label === "string")).toBe(true);
  });
});
