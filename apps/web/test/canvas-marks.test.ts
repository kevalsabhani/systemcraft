import { describe, expect, it } from "vitest";
import { layOut, runEngine, sampleW1 } from "@systemcraft/engine";
import type { ArchEdge, ArchNode, Architecture } from "@systemcraft/shared";
import { failsText, fragileNames, limitReasons } from "../src/format";

const w1 = (constraints: object, change: (a: Architecture) => void = () => {}) => { const a = structuredClone(sampleW1()); Object.assign(a.constraints, constraints); change(a); return runEngine(a); };

describe("what the canvas marks, and how it lays parts out", () => {
  it("names the parts that a design does not survive losing a copy of", () => {
    const r = w1({ requireN1: true });
    expect(r.verdict).toBe("INFEASIBLE");
    expect(r.reliability.fragileNodeIds).toContain("db1");
    expect(failsText(r)).toMatch(/^Does not survive losing one replica of .*Bookings database/);
    expect(limitReasons(r, true).get("db1")).toBe("Only replica");
    expect(limitReasons(r).size).toBe(0);
  });
  it("says so beside another check that fails too", () => {
    const r = w1({ requireN1: true, budgetMonthlyUSD: 10 });
    expect(r.checks.find((c) => c.id === "budget")?.passed).toBe(false);
    expect(fragileNames(r)).toContain("Bookings database");
  });
  it("does not blame a part with room to spare for a design that is too full already", () => {
    const r = w1({ requireN1: true }, (a) => { a.nodes.find((n) => n.id === "api1")!.tier.replicas = 12; a.workload.rps = 3000; });
    expect(r.checks.find((c) => c.id === "capacity")?.passed).toBe(false);
    expect(r.reliability.fragileNodeIds).not.toContain("api1");
    expect(r.reliability.fragileNodeIds).toContain("db1");
  });
  it("marks the slowest part when the design is too slow", () => {
    const r = w1({ maxLatencyMs: 60 });
    expect([...limitReasons(r)]).toEqual([["api1", "Slowest"]]);
  });
  it("lays a very long column out in several, with no two parts in one place", () => {
    const nodes = ["lb", ...Array.from({ length: 24 }, (_, i) => `s${i}`), "db"].map((id) => ({ id, type: "compute" })) as ArchNode[];
    const edges = nodes.slice(1, -1).flatMap((n) => [{ from: "lb", to: n.id }, { from: n.id, to: "db" }]) as ArchEdge[];
    layOut(nodes, edges);
    const at = nodes.map((n) => n.position!), height = Math.max(...at.map((p) => p.y)) - Math.min(...at.map((p) => p.y));
    expect(height).toBeLessThan(1900);
    expect(new Set(at.map((p) => `${p.x},${p.y}`)).size).toBe(nodes.length);
    expect(at.at(-1)!.x).toBeGreaterThan(Math.max(...at.slice(0, -1).map((p) => p.x)));
  });
});
