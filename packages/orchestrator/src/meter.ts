// What each person's AI calls have cost today, against the daily limit they set for themselves.
// A call reserves an estimate before it starts (so concurrent calls cannot all pass the check at once), records what it
// actually used when it ends (also when it fails), and releases the reservation.
// With openLedger() the totals are kept in a file and survive a restart (ledger.ts). With openSharedLedger() they are in
// the database, and all servers share them (shared-meter.ts). The functions named *Call and *Now work with either.
import { randomUUID } from "node:crypto";
import type { Db } from "./platform/db";
import type { Model } from "./models";
import { SharedMeter } from "./shared-meter";
import { appendLine, loadLedger, MAX_PEOPLE, type Spend } from "./ledger";

/** Who a call is charged to: a browser or a signed-in person, their own limit, and their team if they have one. */
export interface Payer { who: string; dailyUsd: number; org?: string }
/** `code`: limit = the person's own limit; uncounted = the spend cannot be counted, so no call is made */
export type Refused = { ok: false; code: "limit" | "uncounted" };
export type Verdict = { ok: true } | Refused;
export type Reserved = { ok: true; id: string } | Refused;
export interface Today { today: Spend; ledger: "memory" | "file" | "database" | "unavailable" }

const NOTHING: Spend = { inputTokens: 0, outputTokens: 0, usd: 0 };
/** today's spend of each person */
const people = new Map<string, Spend>();
/** in-flight reservations: id → person and estimate */
const reservations = new Map<string, { who: string; org?: string; usd: number }>();
let day = "";
/** "memory" until openLedger() is called (tests); "unavailable" blocks every LLM call, as spend could not be counted */
let ledger: { kind: "memory" } | { kind: "unavailable" } | { kind: "file"; file: string } | { kind: "database"; shared: SharedMeter } = { kind: "memory" };
let log: (m: string) => void = () => {};
const UNCOUNTED: Refused = { ok: false, code: "uncounted" };
const LIMIT: Refused = { ok: false, code: "limit" };

/** Load today's totals from `file` and record every call there from now on. */
export function openLedger(file: string, logger: (m: string) => void = console.log): void {
  log = logger;
  try {
    const t = loadLedger(file);
    day = today();
    people.clear();
    for (const [who, s] of t.people) people.set(who, s);
    ledger = { kind: "file", file };
    clearInterval(daily);
    daily = setInterval(rollDay, 3600_000).unref(); // also on a day without calls
    log(`spend ledger: ${file}`);
    if (t.unfinished) log(`spend ledger: ${t.unfinished} unfinished call(s) charged at their estimate`);
    if (t.unreadable) log(`spend ledger: ${t.unreadable} unreadable line(s) skipped; the original is in ${file}.damaged`);
  } catch (e) {
    ledger = { kind: "unavailable" };
    log(`spend ledger: unavailable (${(e as Error).message}); live AI is off until it can be read`);
  }
}

function today() { return new Date().toISOString().slice(0, 10); }
function rollDay() {
  if (day === today()) return;
  day = today();
  people.clear();
  // yesterday's lines go: they say who used the AI and when. Calls in progress keep theirs in memory
  if (ledger.kind === "file") try { loadLedger(ledger.file); } catch (e) { log(`spend ledger: could not remove the lines of past days (${(e as Error).message})`); }
}
let daily: NodeJS.Timeout | undefined;

export function usdFor(model: Model, inputTokens: number, outputTokens: number): number {
  return (inputTokens * model.inputUsdPerMTok + outputTokens * model.outputUsdPerMTok) / 1e6;
}

/** What a person's other calls in progress may still cost. */
function held(who: string, except?: string): number {
  let usd = 0;
  for (const [id, r] of reservations) if (r.who === who && id !== except) usd += r.usd;
  return usd;
}

/** Is there room for more after `soFarUsd` of the call `id`? Asked before a run and between a call's rounds. */
export function limitCheck(p: Payer, soFarUsd = 0, id?: string): Verdict {
  if (ledger.kind === "unavailable") return UNCOUNTED;
  rollDay();
  return (people.get(p.who) ?? NOTHING).usd + held(p.who, id) + soFarUsd >= p.dailyUsd ? LIMIT : { ok: true };
}

/** Reserve an estimate for one LLM call. Fails when used + already reserved + this estimate would pass the limit. */
export function reserve(p: Payer, usd: number): Reserved {
  if (ledger.kind === "unavailable") return UNCOUNTED;
  rollDay();
  if ((people.get(p.who) ?? NOTHING).usd + held(p.who) + usd > p.dailyUsd) return LIMIT;
  const id = randomUUID();
  // on disk before the call starts, so a crash during the call cannot hide it
  if (ledger.kind === "file") {
    try { appendLine(ledger.file, { t: "open", id, who: p.who, usd, at: new Date().toISOString() }); }
    catch (e) { log(`spend ledger: could not reserve (${(e as Error).message}); the call was not made`); return UNCOUNTED; }
  }
  reservations.set(id, { who: p.who, org: p.org, usd });
  return { ok: true, id };
}

/** End a call: drop its reservation and charge what it actually used (also when it failed). */
export function settle(id: string, used: Spend): void {
  const r = reservations.get(id);
  if (!r) return;
  reservations.delete(id);
  rollDay();
  const s = people.get(r.who) ?? NOTHING;
  people.delete(r.who); // re-inserted at the end, so the map's first entry is the longest idle
  people.set(r.who, { inputTokens: s.inputTokens + used.inputTokens, outputTokens: s.outputTokens + used.outputTokens, usd: s.usd + used.usd });
  // bound the map on a public server
  if (people.size > MAX_PEOPLE) { const first = people.keys().next().value; if (first !== undefined) people.delete(first); }
  if (ledger.kind === "file") {
    try { appendLine(ledger.file, { t: "close", id, who: r.who, ...used, at: new Date().toISOString() }); }
    catch (e) { log(`spend ledger: could not record a finished call (${(e as Error).message}); a restart will charge its estimate`); }
  }
}

const spentBy = (who: string): Today => { rollDay(); return { today: people.get(who) ?? NOTHING, ledger: ledger.kind }; };

/** Count every call in the database from now on. When it cannot be used, live AI stays off: a server that counted alone
 *  would let a limit be spent once more. */
export async function openSharedLedger(db: Db, file: string, logger: (m: string) => void = console.log): Promise<void> {
  log = logger;
  const shared = new SharedMeter(db, logger);
  try { await shared.open(file); ledger = { kind: "database", shared }; }
  catch (e) { closeLedger(); log(`spend ledger: unavailable (${(e as Error).message}); live AI is off until the server restarts`); }
}
/** false when spend cannot be counted, which stops every LLM call */
export const ledgerReady = (): boolean => ledger.kind !== "unavailable";
const within = <T>(work: Promise<T>, waitMs: number, late: T): Promise<T> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([work, new Promise<T>((r) => { t = setTimeout(() => r(late), waitMs); })]).finally(() => clearTimeout(t));
};
/** Can a call be counted right now? A database that went away after the start says no until it answers again. */
export async function ledgerAnswers(waitMs = 1_000): Promise<boolean> {
  if (ledger.kind !== "database") return ledgerReady();
  return within(ledger.shared.spentBy("").then(() => true, () => false), waitMs, false);
}
export function closeLedger(): void { ledger = { kind: "unavailable" }; }

const failed = (what: string, e: unknown) => { log(`spend ledger: could not ${what} (${(e as Error).message})`); return UNCOUNTED; };
export async function checkCall(p: Payer, soFarUsd = 0, id?: string): Promise<Verdict> {
  if (ledger.kind !== "database") return limitCheck(p, soFarUsd, id);
  return ledger.shared.check(p, soFarUsd, id).catch((e) => failed("check the limit", e));
}
export async function reserveCall(p: Payer, usd: number): Promise<Reserved> {
  if (ledger.kind !== "database") return reserve(p, usd);
  return ledger.shared.reserve(p, usd).catch((e) => failed("reserve, so the call was not made", e));
}
export async function settleCall(id: string, used: Spend): Promise<void> {
  if (ledger.kind !== "database") return settle(id, used);
  await ledger.shared.settle(id, used).catch((e) => { failed("record a finished call, which stays charged at its estimate", e); });
}
/** What a person has spent today. When the shared count does not answer, the ledger is "unavailable". */
export async function meterNow(who: string, waitMs = 1_000): Promise<Today> {
  if (ledger.kind !== "database") return spentBy(who);
  const spend = await within(ledger.shared.spentBy(who).catch(() => null), waitMs, null);
  return spend ? { today: spend, ledger: "database" } : { today: NOTHING, ledger: "unavailable" };
}
/** What everyone's calls together have cost today, for the metrics; null when it cannot be counted. */
export async function spentByAll(waitMs = 1_000): Promise<number | null> {
  if (ledger.kind === "database") return within(ledger.shared.spentByAll().catch(() => null), waitMs, null);
  if (ledger.kind === "unavailable") return null;
  rollDay();
  let usd = 0;
  for (const s of people.values()) usd += s.usd;
  return usd;
}

/** Test hook: forget all usage and reservations. */
export function resetMeter() { if (ledger.kind !== "file") ledger = { kind: "memory" }; people.clear(); reservations.clear(); }
