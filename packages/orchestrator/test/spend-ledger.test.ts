// The daily limits survive a restart: totals are rebuilt from DATA_DIR/spend.jsonl. No network and no LLM here.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let dir = "", file = "";
/** A fresh copy of the module, as after a process restart. */
const start = async () => {
  vi.resetModules();
  const m = await import("../src/meter");
  const log: string[] = [];
  m.openLedger(file, (s) => log.push(s));
  return { ...m, log };
};
const spend = (m: Awaited<ReturnType<typeof start>>, who: string, usd: number) => {
  const r = m.reserve({ who, dailyUsd: 1 }, 0.01);
  if (!r.ok) throw new Error(r.code);
  m.settle(r.id, { inputTokens: 100, outputTokens: 10, usd });
};
const today = async (m: Awaited<ReturnType<typeof start>>, who: string) => (await m.meterNow(who)).today;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sc-ledger-"));
  file = join(dir, "spend.jsonl");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T10:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe("spend ledger", () => {
  it("keeps what each person spent today across restarts, any number of times", async () => {
    let m = await start();
    spend(m, "ann", 0.2); spend(m, "bob", 0.05); spend(m, "ann", 0.1);
    for (let i = 0; i < 3; i++) {
      m = await start();
      expect(await today(m, "ann")).toMatchObject({ inputTokens: 200, outputTokens: 20, usd: expect.closeTo(0.3, 10) });
      expect(await today(m, "bob")).toMatchObject({ inputTokens: 100, usd: 0.05 });
      expect(await m.spentByAll()).toBeCloseTo(0.35, 10);
    }
  });

  it("removes the lines of past days, and still counts a call that ran over midnight", async () => {
    const m = await start();
    spend(m, "ann", 0.2);
    const late = m.reserve({ who: "bob", dailyUsd: 1 }, 0.01);
    vi.setSystemTime(new Date("2026-12-24T00:10:00Z"));
    expect(await today(m, "ann")).toMatchObject({ usd: 0 });
    expect(readFileSync(file, "utf8")).not.toContain("ann");
    if (late.ok) m.settle(late.id, { inputTokens: 1, outputTokens: 1, usd: 0.03 });
    expect(await today(await start(), "bob")).toMatchObject({ usd: 0.03 });
  });

  it("a limit reached before the restart still blocks after it, and only the person who reached it", async () => {
    spend(await start(), "ann", 1);
    const m = await start();
    expect(m.reserve({ who: "ann", dailyUsd: 1 }, 0.01)).toEqual({ ok: false, code: "limit" });
    expect(m.limitCheck({ who: "ann", dailyUsd: 1 })).toEqual({ ok: false, code: "limit" });
    expect(m.reserve({ who: "ann", dailyUsd: 2 }, 0.01).ok).toBe(true); // they raised it
    expect(m.reserve({ who: "bob", dailyUsd: 1 }, 0.01).ok).toBe(true);
  });

  it("a call cut off by a crash stays charged at its estimate", async () => {
    const m = await start();
    expect(m.reserve({ who: "ann", dailyUsd: 1 }, 0.3).ok).toBe(true); // never settled: the process died
    const after = await start();
    expect((await today(after, "ann")).usd).toBeCloseTo(0.3, 10);
    expect(after.log.join()).toMatch(/1 unfinished call/);
    expect((await today(await start(), "ann")).usd).toBeCloseTo(0.3, 10); // charged once, not at every start
  });

  it("everyone starts again at zero on the next UTC day, with or without a restart", async () => {
    const m = await start();
    spend(m, "ann", 0.5);
    vi.setSystemTime(new Date("2026-12-24T00:00:01Z"));
    expect((await today(m, "ann")).usd).toBe(0);
    expect((await today(await start(), "ann")).usd).toBe(0);
  });

  it("a line torn by a crash or a full disk costs neither the lines before it nor those after it", async () => {
    spend(await start(), "ann", 0.1);
    appendFileSync(file, '\n{"t":"open","id":"x","wh');
    const m = await start();
    expect(m.log.join()).toMatch(/1 unreadable line/);
    expect(existsSync(`${file}.damaged`)).toBe(true);
    appendFileSync(file, '\n{"t":"close","id"'); // torn while running
    spend(m, "ann", 0.1);
    expect((await today(await start(), "ann")).usd).toBeCloseTo(0.2, 10);
  });

  it("without a usable ledger no LLM call may start", async () => {
    mkdirSync(file); // a directory where the file should be
    const m = await start();
    expect(m.reserve({ who: "ann", dailyUsd: 1 }, 0.01)).toEqual({ ok: false, code: "uncounted" });
    expect(m.limitCheck({ who: "ann", dailyUsd: 1 })).toEqual({ ok: false, code: "uncounted" });
    expect((await m.meterNow("ann")).ledger).toBe("unavailable"); expect(await m.spentByAll()).toBeNull();
  });

  it("a call whose estimate cannot be written does not start", async () => {
    const m = await start();
    rmSync(dir, { recursive: true });
    expect(m.reserve({ who: "ann", dailyUsd: 1 }, 0.01)).toEqual({ ok: false, code: "uncounted" });
    mkdirSync(dir); // the disk is back: no restart needed
    expect(m.reserve({ who: "ann", dailyUsd: 1 }, 0.01).ok).toBe(true);
  });

  it("is private to the service user and is compacted on start", async () => {
    const m = await start();
    for (let i = 0; i < 50; i++) spend(m, "ann", 0.001);
    const before = statSync(file).size;
    await start();
    expect(statSync(file).size).toBeLessThan(before / 10);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(1); // one person, one line
  });
});

describe("spend settings", () => {
  // NaN compares false with everything, so a typo used to switch a limit off without a word
  it.each(["LLM_INPUT_USD_PER_MTOK", "LLM_OUTPUT_USD_PER_MTOK"])("%s that is not a number of zero or more stops the server", async (name) => {
    try {
      for (const bad of ["3usd", "-1", "Infinity", "NaN"]) {
        process.env[name] = bad;
        vi.resetModules();
        await expect(import("../src/config"), bad).rejects.toThrow(name);
      }
    } finally { delete process.env[name]; }
  });
});
