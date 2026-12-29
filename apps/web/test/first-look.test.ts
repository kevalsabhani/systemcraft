// What places the canvas controls, which route is marked, and what undo keeps over a reload.
import { afterEach, describe, expect, it, vi } from "vitest";
import { clone, runEngine, sampleW1 } from "@systemcraft/engine";
import { markedPath } from "../src/format";
import { panelSpace, toolOpen } from "../src/panelSpace";

const view = (over: object = {}) => ({ panelOpen: true, panelWide: false, tab: "summary", whatIf: "home", improve: "home", aiTab: "advisor", ...over }) as never as Parameters<typeof panelSpace>[0];

describe("the space the side panel takes", () => {
  it("is none when it is closed, or on a phone, where it covers the lower half", () => expect([panelSpace(view({ panelOpen: false }), 1440), panelSpace(view(), 390)]).toEqual([0, 0]));
  it("widens only for a tool, and only where there is room", () => {
    const tool = view({ panelWide: true, tab: "scenarios", whatIf: "surge" });
    expect([panelSpace(view({ panelWide: true }), 1440), panelSpace(tool, 1440), panelSpace(tool, 900)]).toEqual([392, 732, 392]);
  });
  it("a tab's own first page is no tool", () => expect([toolOpen(view({ tab: "scenarios" })), toolOpen(view({ tab: "ai" })), toolOpen(view({ tab: "ai", aiTab: "architect" }))]).toEqual([false, false, true]));
});

describe("the marked route", () => {
  it("is the slowest one when the design works", () => expect(markedPath(runEngine(sampleW1()))).toMatchObject({ overloaded: false, ids: expect.arrayContaining(["api1", "db1"]) }));
  it("runs on to the last part a request visits when parts are overloaded", () => {
    const a = clone(sampleW1()); a.workload.rps *= 3;
    const m = markedPath(runEngine(a));
    expect([m.overloaded, m.ids[0], m.ids.at(-1)]).toEqual([true, "lb1", "db1"]);
  });
});

describe("undo over a reload", () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  const reload = async (now: unknown) => {
    const before = clone(sampleW1()); before.workload.rps = 900;
    kept.clear(); kept.set("systemcraft.history.v1", JSON.stringify({ now, past: [before] }));
    vi.resetModules();
    vi.stubGlobal("window", { addEventListener() {}, location: { hash: "" }, innerWidth: 1440 });
    vi.stubGlobal("location", { hash: "" }); vi.stubGlobal("document", { addEventListener() {}, visibilityState: "visible" });
    vi.stubGlobal("sessionStorage", storage); vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    const page = await import("../src/store");
    page.undo();
    return page.getState().arch.workload.rps;
  };
  it("takes the last steps back on the design they lead to", async () => expect(await reload((await import("../src/store")).getState().arch)).toBe(900));
  it("leaves another design alone", async () => { const other = clone(sampleW1()); other.workload.rps = 77; expect(await reload(other)).not.toBe(900); });
});
