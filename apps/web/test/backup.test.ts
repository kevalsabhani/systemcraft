import { beforeEach, describe, expect, it, vi } from "vitest";

/** the store of a browser that kept these entries */
async function browser(kept: Record<string, string> = {}, full = false) {
  const m = new Map(Object.entries(kept));
  vi.resetModules();
  vi.stubGlobal("localStorage", { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new Error("QuotaExceededError"); m.set(k, v); }, removeItem: (k: string) => m.delete(k) });
  return { store: await import("../src/store"), kept: m };
}
beforeEach(() => { vi.unstubAllGlobals(); });

describe("a backup of every design", () => {
  it("brings My designs and the saved versions to another browser", async () => {
    const a = (await browser()).store;
    a.updateArch((x) => { x.name = "Mine"; x.workload.rps = 777; });
    a.addSnapshot("Before the cache", { ...a.getState().arch, workload: { ...a.getState().arch.workload, rps: 555 } });
    const file = JSON.parse(a.backupFile());
    expect(a.isBackup(file)).toBe(true);
    expect(file.current.schemaVersion).toBeTypeOf("number");

    const { store: b, kept } = await browser();
    expect(b.restoreBackup(file)).toEqual({ added: 2, had: 0, unreadable: 0, noRoom: 0 });
    expect(b.getState().snapshots.map((s) => [s.name, s.arch.workload.rps])).toEqual([["Before the cache", 555]]);
    expect(b.getState().designs.map((d) => [d.arch.name, d.arch.workload.rps])).toEqual([["Mine", 777]]);
    expect(kept.get("systemcraft.snapshots.v2")).toContain("Before the cache");
    // twice adds nothing
    expect(b.restoreBackup(file)).toEqual({ added: 0, had: 2, unreadable: 0, noRoom: 0 });
    // a design changed since the backup stays, and the older one comes in beside it
    b.openDesign(b.getState().designs[0].id); b.updateArch((x) => { x.workload.rps = 888; });
    expect(b.restoreBackup(file)).toMatchObject({ added: 1, had: 1 });
    expect(b.getState().designs.map((d) => [d.arch.name, d.arch.workload.rps]).sort()).toEqual([[expect.stringMatching(/^Mine \(backup of \d{4}-/), 777], ["Mine", 888]]);
    expect(b.restoreBackup(file)).toMatchObject({ added: 0, had: 2 });
  });
  it("leaves the open design alone, and removes nothing when there is no room", async () => {
    const { store } = await browser();
    const open = store.getState().arch;
    for (let i = 0; i < store.MAX_SNAPSHOTS; i++) store.addSnapshot(`v${i}`, { ...open, workload: { ...open.workload, rps: i + 1 } });
    const more = { systemcraftBackup: 1, saved: [{ id: "x", name: "one more", arch: { ...open, workload: { ...open.workload, rps: 9999 } } }, { id: "y", arch: { nodes: 1 } }] };
    expect(store.restoreBackup(more)).toEqual({ added: 0, had: 0, unreadable: 1, noRoom: 1 });
    expect(store.getState().snapshots.map((s) => s.name)).toContain("v0");
    expect(store.getState().arch).toBe(open);
  });
  it("sign-out removes the team's designs and keeps the person's own", async () => {
    const { store, kept } = await browser();
    const own = { ...store.getState().arch, name: "My own" };
    store.loadArch(own);
    store.addSnapshot("mine", own);
    store.loadArch({ ...own, name: "Team plan" }, { team: true });
    store.addSnapshot("a team version", store.getState().arch);
    store.sendToCompare("Team plan v1", { ...own, name: "Team plan" }, true);
    expect(kept.get("systemcraft.design.team")).toBe("1");
    store.clearTeamWork();
    expect(store.getState().snapshots.map((s) => s.name)).toEqual(["mine"]);
    expect([...kept.values()].join()).not.toContain("Team plan");
    // a design of one's own stays on the canvas
    store.loadArch(own); store.clearTeamWork();
    expect(store.getState().arch.name).toBe("My own");
  });
  it("still knows after a reload that the open design is a team's", async () => {
    const a = await browser();
    a.store.loadArch({ ...a.store.getState().arch, name: "Team plan" }, { team: true });
    const b = await browser({ "systemcraft.design.v2": JSON.stringify(a.store.getState().arch), "systemcraft.design.team": "1" });
    expect(b.store.getState().arch.name).toBe("Team plan");
    b.store.clearTeamWork();
    expect(b.store.getState().arch.name).not.toBe("Team plan");
  });
  it("refuses a backup from a newer version", async () => {
    const { store } = await browser();
    expect(() => store.restoreBackup({ systemcraftBackup: 2 })).toThrow("newer version");
    expect(store.isBackup({ nodes: [], edges: [] })).toBe(false);
  });
  it("says so when the browser cannot save", async () => {
    vi.useFakeTimers();
    const { store } = await browser({}, true);
    store.addSnapshot("lost", store.getState().arch);
    vi.runAllTimers();
    vi.useRealTimers();
    expect(() => store.restoreBackup({ systemcraftBackup: 1, saved: [{ name: "x", arch: { ...store.getState().arch, workload: { rps: 3, readRatio: 1, avgPayloadKB: 1 } } }] })).toThrow("no room");
  });
});
