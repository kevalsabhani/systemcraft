// Design links and imports must never crash the page, and design edits can be undone and redone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLES } from "@systemcraft/engine";
import { applyDesign, currentObserved, decodeArch, encodeArch, getState, loadArch, normalizeArch, redo, setObserved, setState, settleObserved, undo, updateArch } from "../src/store";

describe("normalizeArch (design links and imports)", () => {
  it("turns non-string labels and names into strings", () => {
    const a = normalizeArch({ name: { x: 1 }, nodes: [{ id: "a", type: "compute", label: { x: 1 } }], edges: [] });
    expect(typeof a.name).toBe("string");
    expect(typeof a.nodes[0].label).toBe("string");
  });

  it("replaces non-numeric positions and replica counts", () => {
    const a = normalizeArch({ nodes: [{ id: "a", type: "compute", position: "x", tier: { replicas: "lots" } }], edges: [] });
    expect(Number.isFinite(a.nodes[0].position!.x)).toBe(true);
    expect(Number.isFinite(a.nodes[0].position!.y)).toBe(true);
    expect(a.nodes[0].tier.replicas).toBe(1);
  });

  it("refuses duplicate node ids and oversized designs", () => {
    expect(() => normalizeArch({ nodes: [{ id: "a", type: "compute" }, { id: "a", type: "compute" }], edges: [] })).toThrow(/same id/);
    const nodes = Array.from({ length: 201 }, (_, i) => ({ id: `n${i}`, type: "compute" }));
    expect(() => normalizeArch({ nodes, edges: [] })).toThrow(/limit/);
  });

  it("refuses arrays, nulls and non-object edges", () => {
    expect(() => normalizeArch([])).toThrow();
    expect(() => normalizeArch({ nodes: [null], edges: [] })).toThrow();
    expect(() => normalizeArch({ nodes: [], edges: ["x"] })).toThrow();
  });

  it("round-trips a sample through a link", () => {
    const a = SAMPLES[0].build();
    const b = decodeArch(encodeArch(a));
    expect(b.nodes.map((n) => n.id)).toEqual(a.nodes.map((n) => n.id));
    expect(b.workload).toEqual(a.workload);
  });
});

describe("undo and redo", () => {
  it("undoes and redoes a design edit", async () => {
    loadArch(SAMPLES[0].build());
    await new Promise((r) => setTimeout(r, 700)); // outside the coalescing window
    const before = getState().arch.name;
    updateArch((a) => { a.name = "renamed"; });
    expect(getState().arch.name).toBe("renamed");
    expect(getState().history.past).toBeGreaterThan(0);
    undo();
    expect(getState().arch.name).toBe(before);
    expect(getState().history.future).toBe(1);
    redo();
    expect(getState().arch.name).toBe("renamed");
  });

  it("a new edit after an undo clears the redo stack", async () => {
    await new Promise((r) => setTimeout(r, 700));
    updateArch((a) => { a.name = "one"; });
    undo();
    updateArch((a) => { a.name = "two"; });
    expect(getState().history.future).toBe(0);
  });
});

describe("confidence display", () => {
  it("rounds sampled shares to the nearest 5% and keeps 0% and 100% exact", async () => {
    const { approxPct } = await import("../src/components/Confidence");
    expect(approxPct(100)).toBe("100%");
    expect(approxPct(0)).toBe("0%");
    expect(approxPct(69)).toBe("≈70%");
    expect(approxPct(76.5)).toBe("≈75%");
    expect(approxPct(99)).toBe("≈95%");
    expect(approxPct(0.5)).toBe("≈5%");
  });
});

describe("the saved design behind the canvas", () => {
  const link = (id: string) => ({ id, name: id, version: 1, arch: null });
  it("follows undo and redo across designs, and survives an undo right after the first save", () => {
    vi.useFakeTimers();
    const edit = (name: string) => { vi.advanceTimersByTime(1000); updateArch((a) => { a.name = name; }); };
    const open = (id: string | null) => { vi.advanceTimersByTime(1000); loadArch(SAMPLES[0].build()); if (id) setState({ saved: link(id) }); };
    open("A"); edit("a1");
    open("B");
    expect(getState().saved?.id).toBe("B");
    undo(); expect(getState().saved?.id).toBe("A");
    undo(); expect(getState().saved?.id).toBe("A");
    redo(); redo(); expect(getState().saved?.id).toBe("B");
    open(null); expect(getState().saved).toBeNull();
    edit("c1"); setState({ saved: { ...link("C"), version: 3 } });
    undo(); expect(getState().saved).toMatchObject({ id: "C", version: 3 });
    vi.useRealTimers();
  });
});

describe("measurements of a running system", () => {
  // edits within a moment of each other are one undo step, so each here gets its own second
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const later = () => vi.advanceTimersByTime(1000);
  const flat = (v: number) => ({ avg: v, p99: v, max: v });
  it("follow the design: kept over an edit, dropped by a resize, gone with another design, back with undo", () => {
    loadArch(SAMPLES[0].build());
    const id = getState().arch.nodes.find((n) => n.type === "compute")!.id;
    setObserved("a.csv", { [id]: { cpu: flat(20) } }); setObserved("b.csv", { [id]: { errorsPct: 7 } });
    const now = () => currentObserved(getState().arch, getState().observed)[id];
    expect(getState().observed!.from).toBe("a.csv, b.csv"); expect(now()).toEqual({ cpu: flat(20), errorsPct: 7, memory: undefined });
    later(); updateArch((a) => { a.nodes.find((n) => n.id === id)!.tier.replicas += 3; });
    expect(now()).toEqual({ errorsPct: 7 }); // its CPU was measured with fewer copies
    undo(); expect(now()).toMatchObject({ cpu: flat(20), errorsPct: 7 });
    later(); loadArch(SAMPLES[1].build()); expect(getState().observed).toBeNull();
    undo(); expect(now()).toMatchObject({ cpu: flat(20) });
  });
  it("are used up by a change made from the review, and undo returns them", () => {
    loadArch(SAMPLES[0].build());
    const a = getState().arch, id = a.nodes.find((n) => n.type === "compute")!.id;
    setObserved("a.csv", { [id]: { cpu: flat(20), backupDays: 0 } });
    later(); applyDesign({ ...a, workload: { ...a.workload, rps: 500 } }); settleObserved();
    expect(getState().observed!.parts[id]).toEqual({ backupDays: 0 });
    undo(); expect(getState().observed!.parts[id].cpu).toEqual(flat(20));
  });
});
