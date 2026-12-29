// Append-only trace store: engine runs, LLM calls, optimizer runs.
// Postgres when DATABASE_URL is set; otherwise a JSONL file under DATA_DIR; else memory.
// Every row is capped in size before it is stored; the in-memory copy is bounded by bytes, the JSONL file is rotated,
// and only the tail of the file is read back on start, so a public URL cannot grow the process or the disk without bound.
import { appendFileSync, mkdirSync, existsSync, statSync, openSync, readFileSync, readSync, closeSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config";
import { count } from "./metrics";
import type { Db } from "./platform/db";

export interface TraceRow { id: string; kind: string; at: string; runId?: string; sessionId?: string; orgId?: string; summary: string; payload?: unknown }

export interface TraceStore {
  kind: "postgres" | "file" | "memory";
  append(row: Omit<TraceRow, "id" | "at">): Promise<void>;
  /** the most recent rows, newest first, without payloads; only `sessionId`'s rows when it is given */
  recent(limit: number, sessionId?: string): Promise<TraceRow[]>;
  all?(): Promise<TraceRow[]>;
  /** the steps of one AI run, in order */
  byAiRun(id: string): Promise<TraceRow[]>;
  /** delete rows older than this many days (a team's own rows follow the team's setting: platform/store.ts) */
  purge?(days: number): Promise<void>;
}

/** Largest stored row (serialised). A bigger payload is replaced by a truncated preview. */
export const MAX_ROW_BYTES = 16 * 1024;
/** Bytes of rows kept in memory (file and memory stores). */
export const MAX_MEMORY_BYTES = 24 * 1024 * 1024;
/** The JSONL file is moved to traces.jsonl.1 past this size (one old file is kept). */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** How much of the end of the file is read back on start. */
export const TAIL_BYTES = 4 * 1024 * 1024;

/** Cap one row: summary at 500 characters, payload at MAX_ROW_BYTES (AI-run ids and step numbers are kept). */
export function capRow<R extends Omit<TraceRow, "id" | "at">>(r: R): R {
  const summary = typeof r.summary === "string" ? r.summary.slice(0, 500) : "";
  const out = { ...r, summary };
  if (out.payload === undefined) return out;
  let json: string;
  try { json = JSON.stringify(out.payload) ?? ""; } catch { json = ""; }
  if (json.length <= MAX_ROW_BYTES) return out;
  const p = out.payload as { aiRunId?: unknown; seq?: unknown; kind?: unknown } | null;
  const keep = p && typeof p === "object" ? { aiRunId: p.aiRunId, seq: p.seq, kind: p.kind } : {};
  return { ...out, payload: { ...keep, data: { truncated: true, bytes: json.length, preview: json.slice(0, 2000) } } };
}

const strip = ({ payload: _p, sessionId: _s, orgId: _o, ...r }: TraceRow): TraceRow => r;

const cutOff = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString();

class MemoryStore implements TraceStore {
  kind: "memory" | "file" = "memory";
  protected rows: { row: TraceRow; bytes: number }[] = [];
  protected bytes = 0;
  protected keep(row: TraceRow, bytes = JSON.stringify(row).length) {
    this.rows.push({ row, bytes });
    this.bytes += bytes;
    while (this.rows.length > 1 && (this.bytes > MAX_MEMORY_BYTES || this.rows.length > 20_000)) this.bytes -= this.rows.shift()!.bytes;
  }
  async append(r: Omit<TraceRow, "id" | "at">) { this.keep({ id: randomUUID(), at: new Date().toISOString(), ...capRow(r) }); }
  async recent(limit: number, sessionId?: string) {
    const out: TraceRow[] = [];
    for (let i = this.rows.length - 1; i >= 0 && out.length < limit; i--) {
      const r = this.rows[i].row;
      if (sessionId === undefined || r.sessionId === sessionId) out.push(strip(r));
    }
    return out;
  }
  async all() { return this.rows.map((x) => x.row); }
  async purge(days: number) { const from = cutOff(days); this.rows = this.rows.filter((x) => x.row.at >= from); this.bytes = this.rows.reduce((n, x) => n + x.bytes, 0); }
  async byAiRun(id: string) { return this.rows.map((x) => x.row).filter((r) => (r.payload as { aiRunId?: string } | undefined)?.aiRunId === id); }
}

/** The last `bytes` of a file as whole lines (the first, partial line is dropped when the read starts mid-file). */
function readTail(file: string, bytes: number): string[] {
  const size = statSync(file).size;
  const start = Math.max(0, size - bytes);
  const len = size - start;
  const buf = Buffer.alloc(len);
  const fd = openSync(file, "r");
  try { readSync(fd, buf, 0, len, start); } finally { closeSync(fd); }
  const lines = buf.toString("utf8").split("\n");
  if (start > 0) lines.shift();
  return lines;
}

class FileStore extends MemoryStore {
  kind = "file" as const;
  private size = 0;
  constructor(private file: string, private maxFileBytes = MAX_FILE_BYTES) {
    super();
    if (existsSync(file)) {
      this.size = statSync(file).size;
      for (const line of readTail(file, TAIL_BYTES)) if (line.trim()) try { this.keep(JSON.parse(line), line.length); } catch { /* skip */ }
    }
  }
  async append(r: Omit<TraceRow, "id" | "at">) {
    const row = { id: randomUUID(), at: new Date().toISOString(), ...capRow(r) };
    const line = JSON.stringify(row) + "\n";
    this.keep(row, line.length);
    if (this.size + line.length > this.maxFileBytes && this.size > 0) {
      try { renameSync(this.file, `${this.file}.1`); } catch { /* keep appending to the same file */ }
      this.size = 0;
    }
    appendFileSync(this.file, line, { mode: 0o600 }); // it holds what people asked: for the server's own user only
    this.size += Buffer.byteLength(line);
  }
  async purge(days: number) {
    await super.purge(days);
    const from = cutOff(days);
    for (const f of [this.file, `${this.file}.1`]) {
      if (!existsSync(f)) continue;
      const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
      // a line without a readable time goes too
      const kept = lines.filter((l) => { const at = /"at":"([^"]+)"/.exec(l)?.[1]; return at !== undefined && at >= from; });
      if (kept.length === lines.length) continue;
      const text = kept.map((l) => `${l}\n`).join("");
      writeFileSync(`${f}.new`, text, { mode: 0o600 });
      renameSync(`${f}.new`, f);
      if (f === this.file) this.size = Buffer.byteLength(text);
    }
  }
}

type TraceDbRow = { id: string; kind: string; at: Date; run_id: string | null; session_id?: string | null; org_id?: string | null; summary: string; payload?: unknown };

class PgStore implements TraceStore {
  kind = "postgres" as const;
  constructor(private db: Db) {}
  async append(raw: Omit<TraceRow, "id" | "at">) {
    const r = capRow(raw);
    await this.db.query("insert into traces (id, kind, run_id, session_id, org_id, summary, payload) values ($1,$2,$3,$4,$5,$6,$7)",
      [randomUUID(), r.kind, r.runId ?? null, r.sessionId ?? null, r.orgId ?? null, r.summary, r.payload === undefined ? null : JSON.stringify(r.payload)]);
  }
  async byAiRun(id: string) {
    const q = await this.db.query("select id, kind, at, run_id, session_id, org_id, summary, payload from traces where payload->>'aiRunId' = $1 order by at asc, (payload->>'seq')::int asc", [id]);
    return (q.rows as TraceDbRow[]).map((x) =>
      ({ id: x.id, kind: x.kind, at: x.at.toISOString(), runId: x.run_id ?? undefined, sessionId: x.session_id ?? undefined, orgId: x.org_id ?? undefined, summary: x.summary, payload: x.payload }));
  }
  async purge(days: number) { await this.db.query("delete from traces where org_id is null and at < now() - make_interval(days => $1::int)", [days]); }
  async recent(limit: number, sessionId?: string) {
    const q = sessionId === undefined
      ? await this.db.query("select id, kind, at, run_id, summary from traces order by at desc limit $1", [limit])
      : await this.db.query("select id, kind, at, run_id, summary from traces where session_id = $2 order by at desc limit $1", [limit, sessionId]);
    return (q.rows as TraceDbRow[]).map((x) =>
      ({ id: x.id, kind: x.kind, at: x.at.toISOString(), runId: x.run_id ?? undefined, summary: x.summary }));
  }
}

/** A trace store that fails while the app runs (the database goes away, the disk fills up) must not fail the answer it
 *  records: the row is kept in memory, the failure is logged once a minute, and reads show those rows beside the stored ones. */
export function withFallback(store: TraceStore, log: (m: string) => void = console.error): TraceStore {
  const memory = new MemoryStore();
  let last = 0;
  const failed = (what: string, e: unknown) => {
    count("systemcraft_trace_store_errors_total", { op: what });
    if (Date.now() - last > 60_000) { last = Date.now(); log(`trace store: ${what} failed, keeping rows in memory (${(e as Error)?.message ?? e})`); }
  };
  const read = async (what: string, from: () => Promise<TraceRow[]>, kept: () => Promise<TraceRow[]>) => {
    const held = await kept();
    try { return held.length ? [...(await from()), ...held] : await from(); } catch (e) { failed(what, e); return held; }
  };
  return {
    kind: store.kind,
    async append(r) { try { await store.append(r); } catch (e) { failed("append", e); await memory.append(r); } },
    recent: async (limit, sessionId) => (await read("recent", () => store.recent(limit, sessionId), () => memory.recent(limit, sessionId))).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit),
    byAiRun: (id) => read("byAiRun", () => store.byAiRun(id), () => memory.byAiRun(id)),
    async purge(days) { await memory.purge(days); try { await store.purge?.(days); } catch (e) { failed("purge", e); } },
    ...(store.all ? { all: () => read("all", () => store.all!(), () => memory.all()) } : {}),
  };
}

export function createFileStore(file: string, maxFileBytes = MAX_FILE_BYTES): TraceStore {
  return new FileStore(file, maxFileBytes);
}

/** `db` has had its migrations applied (platform/db.ts). */
export async function createTraceStore(log: (m: string) => void = console.log, db: Db | null = null): Promise<TraceStore> {
  if (db) { log("trace store: postgres"); return withFallback(new PgStore(db), log); }
  try {
    mkdirSync(config.dataDir, { recursive: true });
    const s = new FileStore(join(config.dataDir, "traces.jsonl"));
    log(`trace store: file ${join(config.dataDir, "traces.jsonl")}`);
    return withFallback(s, log);
  } catch (e) {
    log(`trace store: memory (${(e as Error).message})`);
    return new MemoryStore();
  }
}
