import { describe, it, expect } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import {
  runEngine, sampleW1, sampleSaas, flashSale, applyMutation, listMutations, mutationId, size, surgeScenario, verticalVsHorizontal,
  swapScenario, evaluateScenario, compare, runArchitect, breaksConstraint, templateDraft, checkStated, clone, applyAll,
} from "../src/index";

describe("mutations", () => {
  it("created ids follow the hashes", () => {
    const q = applyMutation(sampleW1(), { kind: "insert_queue", edge: "api1~db1" });
    expect(q.ok && q.created).toBe("q_e51b8de1");
    const a = sampleW1();
    a.edges = [{ from: "lb1", to: "api1", mode: "sync", traffic: "both", ratio: 1 }, { from: "api1", to: "db1", mode: "sync", traffic: "both", ratio: 1 }];
    a.nodes = a.nodes.filter((n) => n.id !== "cache1");
    const c = applyMutation(a, { kind: "insert_cache", before: "db1" });
    expect(c.ok && c.created).toBe("c_82e64648");
    if (c.ok) {
      expect(c.arch.edges.map((e) => `${e.id}:${e.traffic}`).sort()).toEqual(["api1~c_82e64648:read", "api1~db1:write", "c_82e64648~db1:read", "lb1~api1:both"]);
      expect(runEngine(c.arch).nodes.find((n) => n.nodeId === "db1")!.totalRps.value).toBe(360); // 800 × 0.2 + 200
    }
  });
  it("insert_queue keeps reads sync on a both edge and queues the writes", () => {
    const r = applyMutation(sampleW1(), { kind: "insert_queue", edge: "lb1~api1" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.arch.edges.find((e) => e.id === "lb1~api1")!.traffic).toBe("read");
  });
  it("bypass_node joins neighbours and refuses an entry point", () => {
    const a = sampleW1();
    a.nodes.unshift({ id: "gw1", type: "api_gateway", tier: { instanceSize: "apigw.tier1", replicas: 1 }, config: {} });
    a.edges.unshift({ from: "gw1", to: "lb1", mode: "sync", traffic: "both", ratio: 1 });
    const r = applyMutation(a, { kind: "bypass_node", node: "lb1" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.arch.edges.some((e) => e.from === "gw1" && e.to === "api1")).toBe(true);
    expect(applyMutation(sampleW1(), { kind: "bypass_node", node: "lb1" }).ok).toBe(false);
  });
  it("refuses structurally invalid edits and never partly applies", () => {
    const a = sampleW1();
    expect(applyMutation(a, { kind: "set_replicas", node: "db1", replicas: 17 }).ok).toBe(false);
    expect(applyMutation(a, { kind: "swap_type", node: "cache1", toType: "nosql_db" }).ok).toBe(false);
    expect(applyMutation(a, { kind: "insert_queue", edge: "cache1~db1" }).ok).toBe(false); // reads only
    expect(JSON.stringify(a)).toBe(JSON.stringify(sampleW1()));
  });
  it("lists the five structural mutations on the flash-sale template", () => {
    expect(listMutations(flashSale()).map(mutationId)).toEqual(["insert_queue:api1~db1", "insert_queue:lb1~api1", "swap_type:api1:serverless", "swap_type:db1:nosql_db", "swap_type:lb1:api_gateway"]);
  });
});

describe("Sizer", () => {
  it("gives a capacity certificate when the write floor is above the largest tier", () => {
    const s = size(flashSale(), { mode: "optimise", enforceBudget: true, enforceLatency: true });
    expect(s.claim).toBe("proven_infeasible");
    expect(s.certificate?.node).toBe("db1");
  });
  it("W1 sized in optimise mode is W1 itself (the cheapest that passes)", () => {
    const s = size(sampleW1(), { mode: "optimise" });
    expect(s.claim).toBe("proven_minimum");
    expect(s.mutations).toEqual([]);
    expect(s.cost).toBe(322.15);
  });
  it("matches an exhaustive search on a micro-catalogue (2 tiers, up to 4 replicas)", { timeout: 180_000 }, () => { // thousands of runs: slow on a busy machine
    const micro = { maxTiers: 2, maxReplicas: 4 };
    const cases: Architecture[] = [];
    for (const [rps, lat] of [[600, 150], [300, 60], [800, 60], [500, 40]] as const) {
      const a = sampleW1(); a.workload.rps = rps; a.constraints.maxLatencyMs = lat; cases.push(a);
    }
    for (const a of cases) {
      const s = size(a, { mode: "optimise", enforceLatency: true, micro });
      // exhaustive
      let best: number | null = null;
      const opts = a.nodes.map((n) => {
        const tiers = { load_balancer: ["lb.small", "lb.medium"], compute: ["compute.small", "compute.medium"], memory_cache: ["cache.small", "cache.medium"], relational_db: ["sql.small", "sql.medium"] }[n.type as "compute"];
        const o: [string, number][] = [];
        for (const t of tiers) for (let k = 1; k <= 4; k++) o.push([t, k]);
        return o;
      });
      const idx = [0, 0, 0, 0];
      const total = opts.reduce((x, o) => x * o.length, 1);
      for (let c = 0; c < total; c++) {
        let rem = c;
        for (let i = 0; i < 4; i++) { idx[i] = rem % opts[i].length; rem = Math.floor(rem / opts[i].length); }
        const b = clone(a);
        b.nodes.forEach((n, i) => { n.tier = { instanceSize: opts[i][idx[i]][0], replicas: opts[i][idx[i]][1] }; });
        b.constraints.budgetMonthlyUSD = null;
        const r = runEngine(b, { skipReliability: true, skipDigest: true });
        if (r.verdict === "FEASIBLE" && (best === null || (r.monthlyCost.value as number) < best)) best = r.monthlyCost.value as number;
      }
      if (s.claim === "proven_minimum") expect(s.cost, `rps ${a.workload.rps}`).toBe(best);
      if (s.claim === "proven_infeasible") expect(best).toBeNull();
      if (s.claim !== "proven_infeasible") expect(s.cost, `rps ${a.workload.rps}, ${a.constraints.maxLatencyMs} ms`).toBe(best);
    }
  });
});

describe("scenarios", () => {
  it("3× surge: three nodes newly bottlenecked; cost to survive $77.86 / $364.60", () => {
    const r = surgeScenario(sampleW1(), 3);
    expect(r.newlyBottlenecked).toEqual(["api1", "db1", "lb1"]);
    expect(r.costToSurvive).toEqual({ duringPeak: 77.86, always: 364.6 });
    expect(r.survives).toBe(true);
  });
  it("vertical vs horizontal on db1 at 3×: vertical sql_medium × 1, horizontal write-bound", () => {
    const a = applyAll(sampleW1(), [{ kind: "set_workload", key: "peakMultiplier", value: 3 }]);
    if (!a.ok) throw new Error();
    const v = verticalVsHorizontal(a.arch, "db1");
    const by = Object.fromEntries(v.options.map((o) => [o.kind, o]));
    expect([by.vertical.tier, by.vertical.replicas, by.vertical.nodeCost]).toEqual(["sql.medium", 1, 134.64]);
    expect(by.horizontal.feasible).toBe(false);
    expect(by.horizontal.limit).toMatch(/every write goes to one/);
  });
  it("NoSQL at 3×: +$294.20 and −20.00 ms against keeping the relational database", () => {
    const a = evaluateScenario(sampleW1(), { id: "a", label: "a", mutations: [{ kind: "set_workload", key: "peakMultiplier", value: 3 }], sizing: "repair" });
    const b = evaluateScenario(sampleW1(), { id: "b", label: "b", mutations: [{ kind: "set_workload", key: "peakMultiplier", value: 3 }, { kind: "swap_type", node: "db1", toType: "nosql_db" }], sizing: "repair" });
    const c = compare(a.result, b.result);
    expect(c.cost.delta.value).toBe(294.2);
    expect(c.latency.delta.value).toBe(-20);
    expect(c.diffs.find((d) => d.figure === "node.db1.cost")?.direction).toBe("up");
  });
  it("swap scenario sizes only the swapped node", () => {
    const s = swapScenario(sampleW1(), { kind: "swap_type", node: "db1", toType: "nosql_db" });
    expect(s.run.result.nodes.find((n) => n.nodeId === "api1")!.replicas).toBe(5);
  });
});

describe("Architect (deterministic proposer)", () => {
  it("flash sale: 11 candidates, NoSQL at $1,478.08", async () => {
    const r = await runArchitect(flashSale());
    expect([r.verdict, r.candidatesChecked, r.bestResult?.monthlyCost.value, r.stoppedBy]).toEqual(["FEASIBLE", 11, 1478.08, "no_improving_move"]);
    expect(r.ledger[0].decision).toBe("CAPACITY_INFEASIBLE");
    expect(r.ledger.filter((l) => l.round === 1).map((l) => l.totalCost)).toEqual([1881.23, 1881.04, null, 1478.08, null, 1588.93]); // the last: a broker in the place of the first queue
  });
  it("W1: 6 candidates, keeps $322.15", async () => {
    const r = await runArchitect(sampleW1());
    expect([r.verdict, r.candidatesChecked, r.bestResult?.monthlyCost.value]).toEqual(["FEASIBLE", 6, 322.15]);
  });
  it("W1 at $300: infeasible, not proven, limited by budget at api1", async () => {
    const a = sampleW1(); a.constraints.budgetMonthlyUSD = 300;
    const r = await runArchitect(a);
    expect([r.verdict, r.proof, r.candidatesChecked]).toEqual(["INFEASIBLE", "none", 6]);
    expect(r.limiting).toMatchObject({ check: "budget", figure: "total.cost", value: 322.15, component: "api1", componentValue: 180.2 });
  });
  it("10 KB with data sent out: infeasible, proven by the workload test", async () => {
    const a = sampleW1(); a.workload.avgPayloadKB = 10; a.workload.includeTransferOut = true;
    const r = await runArchitect(a);
    expect([r.verdict, r.proof, r.stoppedBy, r.candidatesChecked]).toEqual(["INFEASIBLE", "workload", "workload_test", 0]);
  });
  it("require_strong_consistency on the tenant database rules out the NoSQL swap and a queue on its write edge", () => {
    const a = sampleSaas();
    const cs = [{ kind: "require_strong_consistency" as const, node: "db1" }];
    expect(breaksConstraint(a, { kind: "swap_type", node: "db1", toType: "nosql_db" }, cs)).toBeTruthy();
    expect(breaksConstraint(a, { kind: "insert_queue", edge: "api1~db1" }, cs)).toBeTruthy();
    expect(breaksConstraint(a, { kind: "swap_type", node: "api1", toType: "serverless" }, cs)).toBeNull();
  });
  it("is deterministic", async () => {
    const x = await runArchitect(flashSale()), y = await runArchitect(flashSale());
    expect(JSON.stringify(x.ledger)).toBe(JSON.stringify(y.ledger));
  });
});

describe("AI draft fallback", () => {
  it("reads the flash-sale sentence and picks the web template", () => {
    const d = templateDraft("Flash-sale checkout: 2,000 RPS normally, 10× peaks, $3,000/month.");
    expect(d.form.stated.map((s) => [s.field, s.value])).toEqual([["rps", 2000], ["peakMultiplier", 10], ["budget", 3000]]);
    expect(d.template).toBe("web");
  });
  it("rejects a quote that is not in the requirement or holds two numbers", () => {
    const { stated, diagnostics } = checkStated("we see 500 rps", [{ field: "rps", quote: "5000 rps" }, { field: "rps", quote: "500 rps" }, { field: "budget", quote: "we see 500 rps" }]);
    expect(stated).toEqual([{ field: "rps", quote: "500 rps", value: 500 }]);
    expect(diagnostics.map((d) => d.code)).toEqual(["STATED_VALUE_REJECTED", "STATED_VALUE_REJECTED"]);
  });
  it("picks the queue template for pipeline words", () => {
    expect(templateDraft("An event pipeline at 500 rps").template).toBe("queue");
  });
});
