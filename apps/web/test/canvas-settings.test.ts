// Parts that nothing leads to, settings named for people, and tidying up.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { edgeId, layOut, runEngine, SAMPLES } from "@systemcraft/engine";
import type { ArchEdge, ArchNode, Architecture } from "@systemcraft/shared";
import { strayEntries } from "../src/format";
import { getState, loadArch, removeElements, setState } from "../src/store";

const part = (id: string, type: string): ArchNode => ({ id, type, label: id, tier: { instanceSize: "", replicas: 1 }, config: {} });
const link = (from: string, to: string): ArchEdge => ({ from, to, mode: "sync", traffic: "both", ratio: 1 });
const shape = (nodes: ArchNode[], edges: ArchEdge[]): Architecture => ({ ...SAMPLES[0].build(), nodes, edges });

beforeEach(() => { vi.useFakeTimers(); setState({ toast: null }); });

describe("a part that nothing leads to", () => {
  const nodes = [part("lb", "load_balancer"), part("api", "compute"), part("worker", "compute"), part("db", "relational_db")];
  it("is named when the design has a real way in", () => {
    expect(strayEntries(shape(nodes, [link("lb", "api"), link("api", "db"), link("worker", "db")])).map((n) => n.id)).toEqual(["worker"]);
    expect(strayEntries(shape(nodes, [link("lb", "api"), link("api", "db"), link("api", "worker"), link("worker", "db")]))).toEqual([]);
  });
  it("is no surprise where requests can only start there, or where a share of the traffic says so", () => {
    expect(strayEntries(shape(nodes.slice(1), [link("api", "db"), link("worker", "db")]))).toEqual([]);
    const shared = nodes.map((n) => (n.id === "worker" ? { ...n, entryShare: 1 } : n));
    expect(strayEntries(shape(shared, [link("lb", "api"), link("api", "db"), link("worker", "db")]))).toEqual([]);
  });
  it("is announced when removing a connection leaves it so", () => {
    loadArch(SAMPLES[0].build());
    const a = getState().arch, cache = a.nodes.find((n) => n.type === "memory_cache")!;
    const into = a.edges.filter((e) => e.to === cache.id).map((e) => edgeId(e));
    removeElements([], into);
    expect(strayEntries(getState().arch).map((n) => n.id)).toEqual([cache.id]);
    expect(getState().toast?.text).toMatch(/Nothing leads to/);
  });
});

describe("settings named for people", () => {
  it("says what is wrong in words, with the field in brackets", () => {
    const a = SAMPLES[0].build();
    const bad = runEngine({ ...a, workload: { ...a.workload, rps: -1, readRatio: 7 } }).issues.map((i) => i.message).join(" ");
    expect(bad).toMatch(/Requests a second \(rps\) must be from 0/);
    expect(bad).toMatch(/The share of reads \(readRatio\) must be from 0 to 1/);
    expect(bad).not.toMatch(/Workload field/);
  });
});

describe("tidying up", () => {
  it("orders a column by what leads to it, so that straight pairs do not cross", () => {
    const nodes = [part("lb", "load_balancer"), part("a", "compute"), part("b", "compute"), part("dbB", "relational_db"), part("dbA", "relational_db")];
    layOut(nodes, [link("lb", "a"), link("lb", "b"), link("a", "dbA"), link("b", "dbB")]);
    const y = (id: string) => nodes.find((n) => n.id === id)!.position!.y;
    expect(Math.sign(y("a") - y("b"))).toBe(Math.sign(y("dbA") - y("dbB")));
  });
});
