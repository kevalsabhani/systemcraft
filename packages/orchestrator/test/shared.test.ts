// Several servers on one database: they share the daily limits, and any of them can answer for a background job.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Jobs } from "../src/jobs";
import { checkCall, meterNow, openSharedLedger, reserveCall, resetMeter, settleCall } from "../src/meter";
import { SharedMeter } from "../src/shared-meter";
import { migrate, type Db } from "../src/platform/db";
import { testDb } from "./platform-helpers";

let db: Db, a: SharedMeter, b: SharedMeter;
const file = () => join(mkdtempSync(join(tmpdir(), "sc-shared-")), "spend.jsonl");
beforeAll(async () => { db = await testDb(); await migrate(db); a = new SharedMeter(db); b = new SharedMeter(db); }, 60_000);
afterAll(async () => { resetMeter(); await db.close(); });
beforeEach(async () => { await db.query("delete from ai_calls"); await db.query("delete from ai_jobs"); });
const ann = { who: "browser-of-ann", dailyUsd: 1 }, bob = { who: "browser-of-bob", dailyUsd: 1 };
const cost = (usd: number) => ({ inputTokens: 10, outputTokens: 5, usd });

describe("daily limits shared by all servers", () => {
  it("counts another server's running and finished calls", async () => {
    const r = await a.reserve(ann, 0.6); expect(r.ok).toBe(true);
    expect(await b.reserve(ann, 0.6)).toEqual({ ok: false, code: "limit" });
    if (r.ok) await a.settle(r.id, cost(0.1));
    expect(await b.spentBy(ann.who)).toEqual(cost(0.1));
    expect((await b.reserve(ann, 0.6)).ok).toBe(true);
  });
  it("lets only as many through as fit when many ask at once", async () => {
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).reserve(ann, 0.24)));
    expect(all.filter((x) => x.ok)).toHaveLength(4); // 4 × $0.24 = $0.96 of $1
  });
  it("holds each person to their own limit, and a running call to what the others leave", async () => {
    const r = await a.reserve(ann, 0.5); if (!r.ok) throw new Error();
    expect((await b.reserve(bob, 0.9)).ok).toBe(true);
    expect((await b.reserve({ ...ann, dailyUsd: 2 }, 0.9)).ok).toBe(true); // $1.40 held, of which $0.50 is r's own estimate
    expect((await a.check({ ...ann, dailyUsd: 2 }, 1, r.id)).ok).toBe(true);
    expect(await a.check({ ...ann, dailyUsd: 2 }, 1.1, r.id)).toEqual({ ok: false, code: "limit" });
    expect(await a.reserve({ who: "none", dailyUsd: 0 }, 0.01)).toEqual({ ok: false, code: "limit" });
  });
  it("starts a new day at zero, and settles a call once", async () => {
    const r = await a.reserve(ann, 0.9); if (!r.ok) throw new Error();
    await a.settle(r.id, cost(0.9)); await a.settle(r.id, cost(0));
    expect((await a.spentBy(ann.who)).usd).toBeCloseTo(0.9, 6); expect(await a.spentByAll()).toBeCloseTo(0.9, 6);
    await db.query("update ai_calls set at = at - interval '1 day'");
    expect((await a.spentBy(ann.who)).usd).toBe(0); expect((await a.reserve(ann, 0.9)).ok).toBe(true);
  });
  it("carries over what the file ledger had counted today for each person, once", async () => {
    const f = file(); writeFileSync(f, `${JSON.stringify({ t: "total", day: new Date().toISOString().slice(0, 10), who: ann.who, ...cost(0.7) })}\n`);
    await openSharedLedger(db, f, () => {}); await openSharedLedger(db, f, () => {});
    expect(await meterNow(ann.who)).toEqual({ today: cost(0.7), ledger: "database" });
    expect((await reserveCall(ann, 0.4)).ok).toBe(false); expect((await reserveCall(bob, 0.4)).ok).toBe(true);
    const r = await reserveCall(ann, 0.2); expect(r.ok).toBe(true);
    if (r.ok) await settleCall(r.id, cost(0.05)); expect((await meterNow(ann.who)).today.usd).toBeCloseTo(0.75, 6);
  });
  it("makes no call when the database cannot count it", async () => {
    const said: string[] = [], broken: Db = { ...db, query: () => Promise.reject(new Error("gone")), tx: () => Promise.reject(new Error("gone")) };
    await openSharedLedger(broken, file(), (m) => said.push(m));
    expect(await reserveCall(ann, 0.1)).toEqual({ ok: false, code: "uncounted" }); expect((await checkCall(ann)).ok).toBe(false);
    expect(said.join()).toContain("live AI is off");
  });
});

describe("background jobs on several servers", () => {
  const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error("timed out"); };
  const say = (e: unknown) => (e as Error).message;
  it("any server shows progress and the result, to the owner only", async () => {
    const one = new Jobs(db, undefined, 30), two = new Jobs(db, undefined, 30);
    let finish = (_: unknown) => {};
    const job = await one.start("ann", async (_s, progress) => { progress("round 1"); return new Promise((r) => { finish = r; }); }, say);
    await until(async () => (await two.get(job.id, "ann"))?.progress.length === 1);
    expect(await two.get(job.id, "bob")).toBeNull();
    finish({ cost: 5 }); await until(async () => (await two.get(job.id, "ann"))?.status === "done");
    expect((await two.get(job.id, "ann"))!.result).toEqual({ cost: 5 }); one.stopAll();
  });
  it("a job that nobody asks about is stopped; asking any server keeps it going", async () => {
    const one = new Jobs(db, undefined, 20, 400), two = new Jobs(db), alone = new Jobs(null, undefined, 20, 100), wait = (s: AbortSignal) => new Promise((_, no) => s.addEventListener("abort", () => no(new Error("Stopped."))));
    const kept = await one.start("ann", wait, say), left = await alone.start("ann", wait, say);
    for (let i = 0; i < 20; i++) { expect((await two.get(kept.id, "ann"))!.status).toBe("running"); await new Promise((r) => setTimeout(r, 40)); }
    expect(left.status).toBe("cancelled"); expect(kept.status).toBe("running");
    await until(async () => kept.status === "cancelled"); one.stopAll(); alone.stopAll();
  });
  it("another server can stop it, and a server that died is not waited for", async () => {
    const one = new Jobs(db, undefined, 30), two = new Jobs(db);
    let stopped = false;
    const job = await one.start("ann", (s) => new Promise((_, no) => s.addEventListener("abort", () => { stopped = true; no(new Error("stopped")); })), say);
    expect((await two.cancel(job.id, "ann"))!.status).toBe("cancelled"); await until(async () => stopped);
    expect((await one.get(job.id, "ann"))!.status).toBe("cancelled"); one.stopAll();
    const lost = await two.start("ann", () => new Promise(() => {}), say); two.stopAll();
    await db.query("update ai_jobs set beat = now() - interval '2 minutes' where id = $1", [lost.id]);
    expect(await new Jobs(db).get(lost.id, "ann")).toMatchObject({ status: "failed", error: expect.stringContaining("Run it again") });
  });
});
