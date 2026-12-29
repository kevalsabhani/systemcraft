// Designs from a newer version of SystemCraft: the page says why it cannot open one, and never saves over it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleW1 } from "@systemcraft/engine";

class Box { m = new Map<string, string>(); get length() { return this.m.size; } key(i: number) { return [...this.m.keys()][i] ?? null; } getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } }
const NOW = "systemcraft.design.v2", KEPT = "systemcraft.design.unread", SAVED = "systemcraft.snapshots.v2";
let device: Box;
const open = async (hash = "") => {
  vi.resetModules();
  vi.stubGlobal("localStorage", device); vi.stubGlobal("sessionStorage", new Box());
  vi.stubGlobal("window", { location: { hash }, addEventListener() {}, matchMedia: () => ({ addEventListener() {} }) });
  const store = await import("../src/store"); await vi.runOnlyPendingTimersAsync(); return store;
};
beforeEach(() => { device = new Box(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const newer = () => ({ ...sampleW1(), name: "From tomorrow", schemaVersion: 99 });

describe("designs from a newer version", () => {
  it("the saved one is kept, the person is told, and it is back once it can be read", async () => {
    const raw = JSON.stringify(newer()); device.setItem(NOW, raw);
    const first = await open();
    expect(first.getState().arch.name).not.toBe("From tomorrow"); const [key, kept] = [...device.m].find(([k]) => k.startsWith("systemcraft.my."))!; expect(JSON.parse(kept).arch).toEqual(JSON.parse(raw)); expect(first.getState().unreadDesigns).toBe(1);
    expect(JSON.stringify(first.getState().toast)).toContain("saved by a newer version of SystemCraft (format 99");
    expect(JSON.parse(device.getItem(NOW)!).schemaVersion).toBe(1);
    // the same browser, once this version knows the format
    device.setItem(key, JSON.stringify({ at: "2027-01-01", arch: { ...newer(), schemaVersion: 1 } }));
    expect((await open()).getState().designs.map((d) => d.arch.name)).toEqual(["From tomorrow"]);
    // where an earlier version put it
    device.setItem(KEPT, JSON.stringify({ ...newer(), name: "From before", schemaVersion: 1 }));
    expect((await open()).getState().designs.map((d) => d.arch.name)).toContain("From before"); expect(device.getItem(KEPT)).toBeNull();
  });
  it("saved versions are written back as they were", async () => {
    device.setItem(SAVED, JSON.stringify([{ id: "s1", name: "Old", at: "", arch: sampleW1() }, { id: "s2", name: "New", at: "", arch: newer() }]));
    const s = await open(); expect(s.getState().snapshots.map((x) => x.id)).toEqual(["s1"]);
    s.addSnapshot("Third", sampleW1());
    expect((JSON.parse(device.getItem(SAVED)!) as { arch: { schemaVersion?: number } }[]).some((x) => x.arch.schemaVersion === 99)).toBe(true);
  });
  it("a shared link that cannot be read says so, and opens the person's own design", async () => {
    const good = await open(), link = good.encodeArch(sampleW1());
    expect(good.decodeArch(link).schemaVersion).toBe(1);
    const cut = await open(`#design=${link.slice(0, 60)}`);
    expect(JSON.stringify(cut.getState().toast)).toContain("The link is damaged or cut short.");
    const enc = Buffer.from(JSON.stringify(newer())).toString("base64url"), s = await open(`#design=${enc}`);
    expect(JSON.stringify(s.getState().toast)).toContain("format 99"); expect(s.getState().arch.name).not.toBe("From tomorrow");
  });
});
