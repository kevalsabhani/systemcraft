// My designs and the addresses of the pages: which designs are kept, what an address opens, and that nothing is lost on
// the way from one design or page to another.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLES, sampleW1 } from "@systemcraft/engine";
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { PAGES, pageAt } from "../src/pages";
import { dayOf } from "../src/panels/MyDesigns";
import { failureRows } from "../src/panels/Scenarios";

class Box { m = new Map<string, string>(); /** refuses these */ full = (_k: string) => false; get length() { return this.m.size; } key(i: number) { return [...this.m.keys()][i] ?? null; } getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { if (this.full(k)) throw new Error("QuotaExceededError"); this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } }
/** one tab: its address, its history, and the events the browser sends */
class Tab {
  on = new Map<string, ((e: unknown) => void)[]>();
  entries: { url: string; state: unknown }[]; at = 0;
  constructor(url: string, state: unknown = null) { this.entries = [{ url, state }]; }
  get now() { return this.entries[this.at]; }
  get window() {
    const tab = this;
    return {
      innerWidth: 1440, matchMedia: () => ({ addEventListener() {} }),
      addEventListener: (t: string, f: (e: unknown) => void) => void tab.on.set(t, [...(tab.on.get(t) ?? []), f]),
      get location() { const u = new URL(tab.now.url, "https://app.test"); return { origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash }; },
      history: {
        get state() { return tab.now.state; },
        replaceState: (state: unknown, _: string, url: string) => { tab.entries[tab.at] = { url, state }; },
        pushState: (state: unknown, _: string, url: string) => { tab.entries = [...tab.entries.slice(0, tab.at + 1), { url, state }]; tab.at++; },
      },
    };
  }
  fire(t: string, e: unknown = {}) { for (const f of this.on.get(t) ?? []) f(e); }
  back() { this.at--; this.fire("popstate"); this.fire("hashchange"); }
}
let device: Box;
const open = async (url = "/", state: unknown = null, session = new Box()) => {
  vi.resetModules();
  const tab = new Tab(url, state);
  vi.stubGlobal("localStorage", device); vi.stubGlobal("sessionStorage", session); vi.stubGlobal("window", tab.window);
  const store = await import("../src/store"); await vi.advanceTimersByTimeAsync(10);
  return { store, tab, session, reload: () => { tab.fire("pagehide"); return open(tab.now.url, tab.now.state, session); }, names: () => store.getState().designs.map((d) => d.arch.name) };
};
type Open = Awaited<ReturnType<typeof open>>;
const settle = () => vi.advanceTimersByTimeAsync(1000);
const rename = (s: Open["store"], name: string) => s.updateArch((a) => { a.name = name; });
beforeEach(() => { device = new Box(); vi.useFakeTimers({ now: new Date("2026-12-24T10:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("which designs are kept", () => {
  it("an example is not, until it is changed; moving a component is no change", async () => {
    const { store, names } = await open(); await settle();
    expect(names()).toEqual([]); expect(store.getState().mine).toBeNull();
    store.updateArch((a) => { a.nodes[0].position = { x: 5, y: 5 }; }); await settle();
    expect(names()).toEqual([]);
    rename(store, "Shop"); await settle();
    expect(names()).toEqual(["Shop"]); expect(store.getState().mine).toBe(store.getState().designs[0].id);
    // more edits stay one design
    rename(store, "Shop 2"); await settle(); expect(names()).toEqual(["Shop 2"]);
  });
  it("a blank canvas is, once it has a component", async () => {
    const { store, names } = await open();
    store.loadArch(store.emptyDesign()); rename(store, "Blank"); await settle(); expect(names()).toEqual([]);
    store.addNode("compute"); await settle(); expect(names()).toEqual(["Blank"]);
  });
  it("an imported design is, at once", async () => {
    const { store, names } = await open();
    store.loadOwn({ ...sampleW1(), name: "Imported" }); expect(names()).toEqual(["Imported"]);
  });
  it("an edit made just before another design opens is kept with its own design", async () => {
    const { store } = await open();
    rename(store, "First"); store.loadOwn({ ...sampleW1(), name: "Second" }); rename(store, "Second, edited");
    const first = store.getState().designs.find((d) => d.arch.name === "First")!;
    store.openDesign(first.id); rename(store, "First, edited"); await settle();
    expect(store.getState().designs.map((d) => d.arch.name).sort()).toEqual(["First, edited", "Second, edited"]);
  });
  it("undo past the opening of a design goes on in the design before it", async () => {
    const { store } = await open();
    rename(store, "First"); await settle(); store.loadOwn({ ...sampleW1(), name: "Second" }); await settle();
    store.undo(); expect(store.getState().arch.name).toBe("First");
    rename(store, "First again"); await settle();
    expect(store.getState().designs.map((d) => d.arch.name).sort()).toEqual(["First again", "Second"]);
  });
  it("the design from before there was a list goes into it, and an untouched example does not", async () => {
    device.setItem("systemcraft.design.v2", JSON.stringify({ ...sampleW1(), name: "From last month" }));
    const a = await open(); expect(a.names()).toEqual(["From last month"]); expect(a.store.getState().mine).not.toBeNull();
    const again = await open(); expect(again.names()).toEqual(["From last month"]);
    // also when the address holds it, as after an update of the app
    device = new Box(); device.setItem("systemcraft.design.v2", JSON.stringify({ ...sampleW1(), name: "Open last" }));
    const link = `/#design=${a.store.encodeArch(a.store.normalizeArch({ ...sampleW1(), name: "Open last" }))}`, c = await open(link); expect(c.names()).toEqual(["Open last"]); expect(c.store.getState().mine).toBe(c.store.getState().designs[0].id);
    device = new Box(); device.setItem("systemcraft.design.v2", JSON.stringify(EXAMPLES[1].build()));
    expect((await open()).names()).toEqual([]);
  });
  it("one from a newer version is counted, and left as it is", async () => {
    const raw = JSON.stringify({ at: "2026-01-01", arch: { ...sampleW1(), schemaVersion: 99 } }); device.setItem("systemcraft.my.x", raw);
    const { store } = await open(); await settle();
    expect([store.getState().designs.length, store.getState().unreadDesigns, device.getItem("systemcraft.my.x")]).toEqual([0, 1, raw]);
    store.restoreBackup({ systemcraftBackup: 1, designs: [{ id: "x", at: "2026-01-01", arch: { ...sampleW1(), name: "Same id" } }] }); expect(device.getItem("systemcraft.my.x")).toBe(raw); expect(store.getState().designs).toHaveLength(1);
  });
  it("a team's design leaves the list when it is saved for the team, and with the sign-out", async () => {
    const { store, names } = await open();
    store.loadOwn({ ...sampleW1(), name: "Own" });
    store.loadArch({ ...sampleW1(), name: "Plan" }, { team: true }); rename(store, "Plan, edited"); await settle();
    expect(names()).toEqual(["Plan, edited", "Own"]);
    store.savedForTeam(store.openNow(), { id: "t1", name: "Plan", version: 2 }); expect(names()).toEqual(["Own"]); expect(store.getState().arch.name).toBe("Plan, edited");
    rename(store, "Plan, edited twice"); await settle(); expect(names()).toHaveLength(2);
    store.clearTeamWork(); expect(names()).toEqual(["Own"]); expect([...device.m.values()].join()).not.toContain("Plan, edited");
  });
});

describe("undo across designs", () => {
  it("after two reloads does not put one design into another", async () => {
    let t = await open(); t.store.loadOwn({ ...sampleW1(), name: "X" });
    t.store.loadOwn({ ...sampleW1(), name: "A" }); await settle(); rename(t.store, "A1"); await settle(); rename(t.store, "A2"); await settle();
    t = await t.reload(); t.store.openDesign(t.store.getState().designs.find((d) => d.arch.name === "X")!.id); await settle();
    t = await t.reload(); t.store.undo(); await settle();
    expect(t.names().sort()).toEqual(["A2", "X"]);
  });
  it("shows the design before as another tab has changed it", async () => {
    const { store, tab, names } = await open(); store.loadOwn({ ...sampleW1(), name: "A" }); await settle();
    const key = `systemcraft.my.${store.getState().mine}`; store.loadOwn({ ...sampleW1(), name: "X" }); await settle();
    const kept = JSON.parse(device.getItem(key)!); device.setItem(key, JSON.stringify({ ...kept, at: "2026-12-25", arch: { ...kept.arch, name: "A, from the other tab" } })); tab.fire("storage", { key });
    store.undo(); expect(store.getState().arch.name).toBe("A, from the other tab");
    store.updateArch((a) => { a.nodes[0].position = { x: 1, y: 1 }; }); await settle(); expect(names().sort()).toEqual(["A, from the other tab", "X"]);
  });
  it("brings a deleted design back into the list", async () => {
    const { store, names } = await open(); store.loadOwn({ ...sampleW1(), name: "X" }); store.loadOwn({ ...sampleW1(), name: "A" }); await settle();
    store.deleteDesign(store.getState().mine!); await settle(); store.undo(); await settle();
    expect(store.getState().arch.name).toBe("A"); expect(names().sort()).toEqual(["A", "X"]);
  });
});

describe("a team's design", () => {
  const plan = (s: Open["store"]) => s.loadArch({ ...sampleW1(), name: "Plan" }, { team: true });
  const left = (t: Open) => [...device.m.values(), ...t.session.m.values(), t.tab.now.url.includes("design=") ? t.store.decodeArch(t.tab.now.url.split("design=")[1].split("&")[0]).name : ""].join();
  it("is still the team's after Back, after Undo and after a reload", async () => {
    const back = await open(); plan(back.store); await settle(); back.store.go("designs"); back.store.loadOwn({ ...sampleW1(), name: "Own" }); back.store.go("editor"); await settle();
    back.tab.back(); back.tab.back(); expect(back.store.getState().arch.name).toBe("Plan"); rename(back.store, "Plan, edited"); await settle();
    back.store.clearTeamWork(); expect(back.names()).toEqual(["Own"]); expect(left(back)).not.toContain("Plan");
    device = new Box(); let t = await open(); plan(t.store); await settle(); t = await t.reload();
    t.store.loadOwn({ ...sampleW1(), name: "Own" }); await settle(); t.store.undo(); expect(t.store.getState().arch.name).toBe("Plan"); await settle();
    t.store.clearTeamWork(); expect(left(t)).not.toContain("Plan");
  });
  it("is still the team's when another tab has opened something else", async () => {
    let t = await open(); plan(t.store); await settle();
    const other = await open(); other.store.loadOwn({ ...sampleW1(), name: "Own" }); await settle();
    vi.stubGlobal("window", t.tab.window); t = await open(t.tab.now.url, t.tab.now.state, t.session); expect(t.store.getState().arch.name).toBe("Plan");
    t.store.clearTeamWork(); expect(t.store.getState().arch.name).not.toBe("Plan"); expect(left(t)).not.toContain("Plan"); expect(t.names()).toEqual(["Own"]);
  });
  it("does not come back with Back or Undo after sign-out", async () => {
    const t = await open(); plan(t.store); await settle(); t.store.go("report"); t.store.clearTeamWork();
    expect(t.store.canUndo()).toBe(false); const after = await t.reload(); after.tab.entries = t.tab.entries; after.tab.at = t.tab.at;
    after.tab.back(); await settle(); expect(after.store.getState().arch.name).not.toBe("Plan"); expect(left(after)).not.toContain("Plan");
  });
  it("leaves another tab when this one signs out", async () => {
    const t = await open(); plan(t.store); await settle(); device.removeItem("systemcraft.team.pass"); t.tab.fire("storage", { key: "systemcraft.team.pass", newValue: null });
    expect(t.store.getState().arch.name).not.toBe("Plan");
  });
  it("stays marked through a backup", async () => {
    const a = await open(); plan(a.store); rename(a.store, "Plan, edited"); await settle(); const file = JSON.parse(a.store.backupFile());
    device = new Box(); const b = await open(); b.store.restoreBackup(file); expect(b.names()).toEqual(["Plan, edited"]);
    b.store.clearTeamWork(); expect(b.names()).toEqual([]);
  });
  it("a save that ends after another design was opened belongs to the design it was started from", async () => {
    const { store, names } = await open(); store.loadOwn({ ...sampleW1(), name: "Mine" }); store.loadOwn({ ...sampleW1(), name: "For the team" }); await settle();
    const from = store.openNow(); store.openDesign(store.getState().designs.find((d) => d.arch.name === "Mine")!.id);
    store.savedForTeam(from, { id: "t1", name: "For the team", version: 1 }); expect(store.getState().saved).toBeNull(); expect(names()).toEqual(["Mine"]);
    rename(store, "Mine, edited"); await settle(); store.clearTeamWork(); expect(names()).toEqual(["Mine, edited"]);
  });
  it("an edit made during the save stays in the list, as the team's", async () => {
    const { store, names } = await open(); store.loadOwn({ ...sampleW1(), name: "Plan" }); await settle();
    const from = store.openNow(); rename(store, "Plan, edited"); store.savedForTeam(from, { id: "t1", name: "Plan", version: 1 }); await settle();
    expect(names()).toEqual(["Plan, edited"]); expect(store.getState().designs[0].team).toBe(true); expect(store.getState().saved?.version).toBe(1);
  });
});

describe("two tabs", () => {
  /** a change made in another tab: the record as it would write it */
  const other = (t: Open, key: string, name: string, at: string) => { const r = JSON.parse(device.getItem(key)!); device.setItem(key, JSON.stringify({ ...r, at, arch: { ...r.arch, name } })); t.tab.fire("storage", { key }); };
  it("an idle tab follows quick edits in the other to the last one", async () => {
    const t = await open(); t.store.loadOwn({ ...sampleW1(), name: "A" }); await settle(); const key = `systemcraft.my.${t.store.getState().mine}`;
    for (const [i, name] of ["A2", "A3", "A4"].entries()) { other(t, key, name, `2026-12-25T00:00:0${i}Z`); await vi.advanceTimersByTimeAsync(50); }
    expect(t.store.getState().arch.name).toBe("A4"); await settle(); expect(JSON.parse(device.getItem(key)!).arch.name).toBe("A4");
  });
  it("keeps the versions saved in both", async () => {
    const t = await open(), key = "systemcraft.snapshots.v2"; t.store.addSnapshot("one", sampleW1());
    device.setItem(key, JSON.stringify([...JSON.parse(device.getItem(key)!), { id: "s2", name: "two", at: "2026-12-24", arch: sampleW1() }])); t.tab.fire("storage", { key });
    t.store.addSnapshot("three", sampleW1()); expect(JSON.parse(device.getItem(key)!).map((x: { name: string }) => x.name)).toEqual(["one", "two", "three"]);
  });
  it("sign-out in the other also ends the way back by Undo, and from a page the browser had put aside", async () => {
    for (const how of ["storage", "pageshow"]) {
      device = new Box(); const t = await open(); t.store.loadArch({ ...sampleW1(), name: "Plan" }, { team: true }); rename(t.store, "Plan, edited"); await settle();
      if (how === "storage") { t.store.loadOwn({ ...sampleW1(), name: "Own" }); await settle(); }
      for (const [k, v] of [...device.m]) if (k.startsWith("systemcraft.my.") && JSON.parse(v).team) { device.removeItem(k); if (how === "storage") t.tab.fire("storage", { key: k, newValue: null }); }
      device.removeItem("systemcraft.team.pass"); t.tab.fire(how, how === "storage" ? { key: "systemcraft.team.pass", newValue: null } : { persisted: true });
      t.store.undo(); await settle(); expect(t.store.getState().arch.name).not.toContain("Plan"); expect([...device.m.values()].join()).not.toContain("Plan");
    }
  });
  it("Undo does not write over a design that a newer version of the app has saved", async () => {
    const t = await open(); t.store.loadOwn({ ...sampleW1(), name: "X" }); await settle(); const key = `systemcraft.my.${t.store.getState().mine}`; t.store.loadOwn({ ...sampleW1(), name: "Y" }); await settle();
    const raw = JSON.stringify({ at: "2027-01-01", arch: { ...sampleW1(), schemaVersion: 99 } }); device.setItem(key, raw); t.tab.fire("storage", { key });
    t.store.undo(); rename(t.store, "X, edited"); await settle(); expect(device.getItem(key)).toBe(raw); expect(t.names()).toContain("X, edited");
  });
});

describe("the page and the design on the canvas", () => {
  it("Back to My designs and a reload keep the open design and whose it is", async () => {
    let t = await open(); await settle(); t.store.go("designs"); t.store.loadArch({ ...sampleW1(), name: "Plan" }, { team: true }); t.store.go("editor"); await settle(); t.tab.back(); t = await t.reload();
    expect(t.store.getState().arch.name).toBe("Plan"); rename(t.store, "Plan, edited"); await settle(); expect(t.store.getState().designs.map((d) => d.team)).toEqual([true]);
    device = new Box(); t = await open(); t.store.loadArch({ ...sampleW1(), name: "Plan" }, { team: true }); await settle(); t.store.go("designs"); t.store.loadArch(EXAMPLES[1].build()); t.store.go("editor"); await settle(); t.tab.back(); t = await t.reload();
    rename(t.store, "Own"); await settle(); expect(t.store.getState().designs.map((d) => [d.arch.name, d.team])).toEqual([["Own", undefined]]);
    device = new Box(); t = await open(); t.store.loadOwn({ ...sampleW1(), name: "X" }); t.store.loadOwn({ ...sampleW1(), name: "Y" }); await settle(); t.store.go("designs"); t.store.openDesign(t.store.getState().designs.find((d) => d.arch.name === "X")!.id); t.store.go("editor"); await settle(); t.tab.back(); t = await t.reload();
    expect(t.store.getState().arch.name).toBe("X");
  });
  it("the link to a report keeps its design in the address", async () => {
    const s = (await open()).store, u = new URL(s.reportUrl({ ...sampleW1(), name: "Theirs" } as Architecture)); let t = await open(u.pathname + u.hash); await settle(); expect(t.tab.now.url).toBe(u.pathname + u.hash);
    t = await t.reload(); expect(t.store.getState().arch.name).toBe("Theirs");
  });
  it("Back does not return to an older state after a save for the team", async () => {
    const { store, tab } = await open(); store.loadArch({ ...sampleW1(), name: "Plan" }, { team: true }); rename(store, "Plan 2"); await settle(); store.go("compare"); store.go("editor"); rename(store, "Plan 3"); await settle();
    store.savedForTeam(store.openNow(), { id: "t1", name: "Plan", version: 2 }); tab.back(); tab.back(); expect(store.getState().arch.name).toBe("Plan 3"); expect(store.getState().saved?.version).toBe(2);
  });
  it("a design opened from its link joins the list when a backup with it is restored", async () => {
    const a = await open(); a.store.loadOwn({ ...sampleW1(), name: "Mine" }); await settle(); const file = JSON.parse(a.store.backupFile()), link = a.tab.now.url;
    device = new Box(); const b = await open(link); expect(b.names()).toEqual([]); expect(b.store.restoreBackup(file).added).toBe(1); expect(b.names()).toEqual(["Mine"]);
    rename(b.store, "Mine, edited"); await settle(); expect(b.names()).toEqual(["Mine, edited"]);
  });
});

describe("when storage is full or off", () => {
  it("an edit that could not be stored survives a reload and another tab's change, and is stored once there is room", async () => {
    let t = await open(); t.store.loadOwn({ ...sampleW1(), name: "Spare" }); t.store.loadOwn({ ...sampleW1(), name: "A" }); await settle();
    device.full = (k) => k.startsWith("systemcraft.my."); rename(t.store, "A, edited"); await settle(); expect(t.store.getState().toast?.text).toContain("could not save your work");
    t.tab.fire("storage", { key: "systemcraft.my.other" }); expect(t.names()).toContain("A, edited"); expect(t.store.getState().arch.name).toBe("A, edited");
    t = await t.reload(); expect(t.store.getState().arch.name).toBe("A, edited"); expect(t.names().sort()).toEqual(["A, edited", "Spare"]);
    device.full = () => false; t.store.deleteDesign(t.store.getState().designs.find((d) => d.arch.name === "Spare")!.id);
    expect([...device.m].filter(([k]) => k.startsWith("systemcraft.my.")).map(([, v]) => JSON.parse(v).arch.name)).toEqual(["A, edited"]);
  });
  it("the design from before there was a list is not written over until it is in the list", async () => {
    device.setItem("systemcraft.design.v2", JSON.stringify({ ...sampleW1(), name: "From last month" })); device.full = (k) => k.startsWith("systemcraft.my.");
    const link = `/#design=${(await import("../src/store")).encodeArch({ ...sampleW1(), name: "Theirs" } as Architecture)}`;
    const t = await open(link); await settle(); expect(t.store.getState().arch.name).toBe("Theirs"); expect(JSON.parse(device.getItem("systemcraft.design.v2")!).name).toBe("From last month");
    expect(t.store.getState().toast?.text).toContain("could not save your work");
    device.full = () => false; const again = await open(link); await settle(); expect(again.names()).toEqual(["From last month"]);
  });
  it("turned off: says so, and Restore does not claim to have kept anything", async () => {
    device = null as unknown as Box; const { store } = await open(); await settle(); expect(store.getState().toast?.text).toContain("could not save your work");
    expect(() => store.restoreBackup({ systemcraftBackup: 1, designs: [{ id: "d", at: "2026-01-01", arch: { ...sampleW1(), name: "B" } }] })).toThrow("turned off");
  });
});

describe("deleting a design", () => {
  it("opens the next one, and Undo brings it back", async () => {
    const { store, names } = await open();
    store.loadOwn({ ...sampleW1(), name: "One" }); await settle(); store.loadOwn({ ...sampleW1(), name: "Two" }); await settle();
    const back = store.deleteDesign(store.getState().mine!); await settle();
    expect(names()).toEqual(["One"]); expect(store.getState().arch.name).toBe("One");
    back(); await settle(); expect(names()).toEqual(["Two", "One"]); expect(store.getState().arch.name).toBe("Two");
  });
  it("the last one gives way to an example, which is not added", async () => {
    const { store, names } = await open(); store.loadOwn({ ...sampleW1(), name: "Only" });
    store.deleteDesign(store.getState().mine!); await settle();
    expect(names()).toEqual([]); expect(store.getState().arch.name).toBe(EXAMPLES[0].build().name); expect([...device.m.keys()].filter((k) => k.startsWith("systemcraft.my."))).toEqual([]);
  });
});

describe("addresses", () => {
  it("every page has one, and anything unknown is the editor", () => {
    for (const [p, { path }] of Object.entries(PAGES)) { expect(pageAt(path)).toBe(p); expect(pageAt(path === "/" ? path : `${path}/`)).toBe(p); }
    expect([pageAt("/index.html"), pageAt("/nowhere"), pageAt(undefined)]).toEqual(["editor", "editor", "editor"]);
  });
  it("a page opens from its address, and the editor's address holds the design", async () => {
    const { store, tab } = await open("/designs"); expect(store.getState().page).toBe("designs"); expect(tab.now.url).toBe("/designs");
    store.go("editor"); expect(tab.now.url).toMatch(/^\/#design=/); expect(tab.entries).toHaveLength(2);
    tab.back(); expect(store.getState().page).toBe("designs");
  });
  it("Back returns to the design that was open, as it is now", async () => {
    const { store, tab } = await open();
    store.loadOwn({ ...sampleW1(), name: "One" }); rename(store, "One, edited"); store.go("designs");
    store.loadOwn({ ...sampleW1(), name: "Two" }); store.go("editor"); expect(store.getState().arch.name).toBe("Two");
    tab.back(); expect(store.getState().page).toBe("designs");
    tab.back(); expect(store.getState().page).toBe("editor"); expect(store.getState().arch.name).toBe("One, edited");
    await settle(); expect(store.getState().designs.map((d) => d.arch.name).sort()).toEqual(["One, edited", "Two"]);
  });
  it("a shared link opens without joining the list, and leaves one's own design there", async () => {
    const first = await open(); rename(first.store, "Mine"); await settle();
    const link = first.store.encodeArch({ ...sampleW1(), name: "Theirs" } as Architecture);
    const { store, names } = await open(`/#design=${link}`);
    expect(store.getState().arch.name).toBe("Theirs"); expect(names()).toEqual(["Mine"]); expect(store.getState().toast?.text).toContain("Your own designs are under My designs");
    // the same link pasted into an open tab, and one's own design pasted back
    const third = await open("/"); third.tab.entries[0] = { url: `/#design=${third.store.encodeArch(store.getState().designs[0].arch)}`, state: null }; third.tab.fire("hashchange");
    expect(third.store.getState().mine).toBe(store.getState().designs[0].id);
  });
  it("a reload shows the newest state of the design, also when another tab changed it", async () => {
    const { store, tab } = await open(); rename(store, "Shop"); await settle();
    const id = store.getState().mine!, kept = JSON.parse(device.getItem(`systemcraft.my.${id}`)!);
    device.setItem(`systemcraft.my.${id}`, JSON.stringify({ ...kept, arch: { ...kept.arch, name: "Shop, from the other tab" } }));
    const again = await open(tab.now.url, tab.now.state); expect(again.store.getState().arch.name).toBe("Shop, from the other tab"); expect(again.store.getState().mine).toBe(id);
  });
  it("the same design in two tabs: an idle tab takes over the other's edit, and does not write it back", async () => {
    const { store, tab } = await open(); rename(store, "Shop"); await settle();
    const key = `systemcraft.my.${store.getState().mine}`, kept = JSON.parse(device.getItem(key)!), other = JSON.stringify({ ...kept, at: "2026-12-24T11:00:00Z", arch: { ...kept.arch, name: "Edited elsewhere" } });
    device.setItem(key, other); tab.fire("storage", { key }); expect(store.getState().arch.name).toBe("Edited elsewhere");
    await settle(); expect(device.getItem(key)).toBe(other); expect(store.getState().designs).toHaveLength(1);
    rename(store, "Then here"); await settle(); expect(JSON.parse(device.getItem(key)!).arch.name).toBe("Then here");
  });
  it("a link to a report opens the report of that design", async () => {
    const s = (await open()).store, u = new URL(s.reportUrl({ ...sampleW1(), name: "Theirs" } as Architecture));
    const { store } = await open(u.pathname + u.hash); expect([store.getState().page, store.getState().arch.name]).toEqual(["report", "Theirs"]);
  });
});

it("says how long ago in words", () => {
  const now = new Date(2026, 11, 24, 10);
  expect([dayOf(new Date(2026, 11, 24, 1).toISOString(), now), dayOf(new Date(2026, 11, 23, 23).toISOString(), now), dayOf(new Date(2026, 11, 12).toISOString(), now), dayOf("", now)]).toEqual(["today", "yesterday", "on 12 Dec 2026", ""]);
});

describe("component failure", () => {
  const run = async (a: Architecture): Promise<EngineResult> => (await import("@systemcraft/engine")).runEngine(a);
  it("says of each component what losing one replica does, the worst first", async () => {
    const a = sampleW1(), r = await run(a), rows = failureRows(a, r);
    expect(rows).toHaveLength(a.nodes.length);
    expect(rows.filter((x) => x.effect === "stops").map((x) => x.id).sort()).toEqual([...r.reliability.spofNodeIds]);
    expect(rows.filter((x) => x.effect === "stops" || x.effect === "fails").map((x) => x.id).sort()).toEqual([...(r.reliability.fragileNodeIds ?? [])].sort());
    const last = rows.map((x) => x.effect).lastIndexOf("stops"), ok = rows.findIndex((x) => x.effect === "none"); if (ok >= 0) expect(last).toBeLessThan(ok);
  });
  it("never calls a component safe that was not tried", async () => {
    const a = sampleW1(), r = await run(a), id = a.nodes.find((n) => n.type === "compute")!.id;
    const cut = { ...r, nodes: r.nodes.map((n) => ({ ...n, replicas: 5 })), reliability: { ...r.reliability, resilient: false, spofNodeIds: [], fragileNodeIds: ["x"], resilienceNotes: ["Losing one replica of X fails a check: too slow.", "The first 10 components that fail this way are listed"] } };
    expect(failureRows(a, cut).find((x) => x.id === id)!.effect).toBe("untried");
  });
});

it("names the utilization limit that the engine applies", async () => {
  const { runEngine } = await import("@systemcraft/engine"), { utilizationLimit } = await import("../src/format");
  for (const a of [sampleW1(), EXAMPLES[0].build(), { ...EXAMPLES[0].build(), constraints: { ...EXAMPLES[0].build().constraints, maxUtilisation: 0.6 } }]) {
    const said = JSON.stringify(runEngine(a).checks); expect(said).toContain(`${Math.round(utilizationLimit(a) * 100)}%`);
  }
});
