// Designs with a connection missing, and taking out a part that requests pass through.
import { describe, expect, it } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import { applyMutation, clone, costByGroup, finish, joinAround, runEngine, runEngineWork, SAMPLES, sampleW1, swapScenario } from "../src/index";

const without = (a: Architecture, id: string): Architecture => ({ ...clone(a), nodes: clone(a.nodes).filter((n) => n.id !== id), edges: clone(a.edges).filter((e) => e.from !== id && e.to !== id) });
const codes = (a: Architecture) => runEngine(a).issues.map((i) => i.code);

describe("a design with a connection missing", () => {
  it("says that the reads go no further once the cache is taken out", () => {
    expect(codes(without(sampleW1(), "cache1"))).toContain("READS_STOP_HERE");
  });
  it("says nothing of the kind about a design that is whole", () => {
    for (const s of SAMPLES) expect(codes(s.build()).filter((c) => /STOP_HERE/.test(c)), s.label).toEqual([]);
  });
});

describe("taking out a part that requests pass through", () => {
  it("connects its neighbours, so that the store carries the reads the cache took", () => {
    const j = joinAround(sampleW1(), "cache1")!;
    expect(j.arch.nodes.some((n) => n.id === "cache1")).toBe(false);
    expect(runEngine(j.arch).nodes.find((n) => n.nodeId === "db1")!.totalRps.value).toBe(1000);
  });
  it("has nothing to connect around an end of the design", () => {
    expect(joinAround(sampleW1(), "db1")).toBeNull();
  });
});

it("a swap leaves the parts that still cope at their size", () => {
  const w1 = sampleW1(), s = swapScenario(w1, { kind: "swap_type", node: "db1", toType: "nosql_db" });
  const size = (a: Architecture, id: string) => a.nodes.find((n) => n.id === id)!.tier;
  for (const id of ["lb1", "api1", "cache1"]) expect(size(s.run.architecture, id), id).toEqual(size(w1, id));
  expect(s.others).toBe(false);
});

it("the run in steps gives the figures of the run in one go", () => {
  const a = sampleW1(), work = runEngineWork(a);
  let steps = 0;
  while (!work.next().done) steps++;
  expect(steps).toBeGreaterThan(0);
  expect(finish(runEngineWork(a))).toEqual(runEngine(a));
});

it("costs by group add up to the total, to the cent", () => {
  const a = { ...sampleW1(), profile: "production" as const }, r = runEngine(a), { groups, rest } = costByGroup(r, (t) => t);
  expect([...groups.values()].reduce((s, x) => s + x, rest)).toBeCloseTo(r.monthlyCost.value!, 6);
  expect(rest).toBeGreaterThan(0); // data sent out and between zones
});

it("a change that removes a part still applies as before", () => {
  expect(applyMutation(sampleW1(), { kind: "bypass_node", node: "cache1" }).ok).toBe(true);
});
