// The spend ledger: an append-only file that lets the daily limits survive a restart.
// A call writes an "open" line with its estimate before it starts and a "close" line with its real use when it ends.
// An open line without a close is a call the process did not live to settle, so it stays charged at its estimate.
// One server process per file: two servers on one DATA_DIR would each count only their own calls until the next start.
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

export interface Spend { inputTokens: number; outputTokens: number; usd: number }

/** `who`: a browser's random id, or "user:" and the id of a signed-in person. Never a key. */
export type LedgerLine =
  | { t: "open"; id: string; who: string; usd: number; at: string }
  | ({ t: "close"; id: string; who: string; at: string } & Spend)
  // a person's total for a day, written by the compaction on start
  | ({ t: "total"; day: string; who: string } & Spend);

export interface LedgerTotals { /** today's spend of each person */ people: Map<string, Spend>; unfinished: number; unreadable: number }

export const MAX_PEOPLE = 50_000;

/** Write and flush to disk, so that a power cut cannot lose a line for a call that has started. */
function writeDurably(file: string, flag: "a" | "w", text: string) {
  const fd = openSync(file, flag, 0o600);
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
}

/** Each line starts with a newline, so a line torn by a full disk cannot swallow the one after it. */
export function appendLine(file: string, line: LedgerLine) { writeDurably(file, "a", `\n${JSON.stringify(line)}`); }

export function readTotals(text: string, now: Date): LedgerTotals {
  const today = now.toISOString().slice(0, 10);
  const people = new Map<string, Spend>();
  const open = new Map<string, LedgerLine & { t: "open" }>();
  let unreadable = 0;
  const charge = (who: string, s: Spend) => {
    const p = people.get(who);
    people.delete(who); // the newest last
    people.set(who, { inputTokens: (p?.inputTokens ?? 0) + s.inputTokens, outputTokens: (p?.outputTokens ?? 0) + s.outputTokens, usd: (p?.usd ?? 0) + s.usd });
  };
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let l: LedgerLine;
    try { l = JSON.parse(raw) as LedgerLine; } catch { unreadable++; continue; }
    if (!l || typeof l !== "object" || typeof l.who !== "string" || !Number.isFinite(l.usd)) { unreadable++; continue; }
    if (l.t === "open") open.set(l.id, l);
    else if (l.t === "close") { open.delete(l.id); if (l.at.startsWith(today)) charge(l.who, l); }
    else if (l.t === "total") { if (l.day === today) charge(l.who, l); }
    else unreadable++;
  }
  for (const l of open.values()) if (l.at.startsWith(today)) charge(l.who, { inputTokens: 0, outputTokens: 0, usd: l.usd });
  return { people: new Map([...people].slice(-MAX_PEOPLE)), unfinished: open.size, unreadable };
}

/** Read the totals and rewrite the file as just those totals. Throws when the file cannot be read or written. */
export function loadLedger(file: string, now = new Date()): LedgerTotals {
  mkdirSync(dirname(file), { recursive: true });
  const totals = readTotals(existsSync(file) ? readFileSync(file, "utf8") : "", now);
  if (totals.unreadable) copyFileSync(file, `${file}.damaged`); // the compaction drops those lines: keep them to look at
  const day = now.toISOString().slice(0, 10);
  writeDurably(`${file}.tmp`, "w", [...totals.people].map(([who, s]) => `\n${JSON.stringify({ t: "total", day, who, inputTokens: s.inputTokens, outputTokens: s.outputTokens, usd: s.usd } satisfies LedgerLine)}`).join(""));
  renameSync(`${file}.tmp`, file);
  return totals;
}
