// Long AI requests run in the background: the browser starts one, asks how it is getting on, and can stop it. The work
// runs in the server that was asked. With a database its state is kept there too, so that any server can answer for it;
// a job whose server has stopped is reported as failed, because the model calls it was made of ended with it.
import { randomUUID } from "node:crypto";
import type { AiJob } from "@systemcraft/shared";
import type { Db } from "./platform/db";

interface Entry { owner: string; job: AiJob; stop: AbortController; endedAt: number; askedAt: number }
const KEEP_MS = 15 * 60_000, MAX_ENDED = 200, MAX_PROGRESS = 200;
/** how often a running job says it is alive and looks for a request to stop, and when silence means it is gone */
const BEAT_MS = 3_000, LOST_SECONDS = 30;
/** The page asks about its job all the time (once a minute when its tab is in the background). After this much silence
 *  nobody waits for the answer, and the job is stopped. */
const LEFT_MS = 3 * 60_000;

export class Jobs {
  private jobs = new Map<string, Entry>();
  private beat: NodeJS.Timeout | null = null;
  constructor(private db: Db | null = null, private log: (m: string) => void = () => {}, private beatMs = BEAT_MS, private leftMs = LEFT_MS) {}

  async start(owner: string, work: (signal: AbortSignal, progress: (text: string) => void) => Promise<unknown>, describe: (e: unknown) => string): Promise<AiJob> {
    this.sweep();
    const e: Entry = { owner, job: { id: `job_${randomUUID()}`, status: "running", progress: [] }, stop: new AbortController(), endedAt: 0, askedAt: Date.now() };
    this.jobs.set(e.job.id, e);
    if (this.db) {
      await this.quietly(async (db) => {
        await db.query("delete from ai_jobs where beat < now() - interval '1 hour'");
        await db.query("insert into ai_jobs (id, owner, job) values ($1, $2, $3)", [e.job.id, owner, JSON.stringify(e.job)]);
      });
    }
    this.beat ??= setInterval(() => void this.tick(), this.beatMs).unref();
    const end = (status: AiJob["status"], extra: Partial<AiJob>) => { if (e.job.status === "running") Object.assign(e.job, { status }, extra); e.endedAt = Date.now(); void this.save(e); };
    void work(e.stop.signal, (text) => { if (e.job.progress.length < MAX_PROGRESS) e.job.progress.push({ at: new Date().toISOString(), text }); })
      .then((result) => end("done", { result }), (err) => end("failed", { error: describe(err) }));
    return e.job;
  }

  /** Another caller's job looks the same as one that does not exist. */
  async get(id: string, owner: string): Promise<AiJob | null> {
    const e = this.jobs.get(id);
    if (e) { if (e.owner !== owner) return null; e.askedAt = Date.now(); return e.job; }
    if (!this.db) return null;
    const row = (await this.db.query(`update ai_jobs set asked = now() where id = $1 and owner = $2 returning job, beat < now() - interval '${LOST_SECONDS} seconds' as lost`, [id, owner])).rows[0];
    if (!row) return null;
    const job = row.job as AiJob;
    return job.status === "running" && row.lost ? { ...job, status: "failed", error: "The server running this stopped. Run it again." } : job;
  }

  async cancel(id: string, owner: string): Promise<AiJob | null> {
    const e = this.jobs.get(id);
    if (e) {
      if (e.owner !== owner) return null;
      if (e.job.status === "running") { e.job.status = "cancelled"; e.stop.abort(); await this.save(e); }
      return e.job;
    }
    const job = await this.get(id, owner);
    if (!job || job.status !== "running") return job;
    await this.db!.query("update ai_jobs set stop = true where id = $1 and owner = $2", [id, owner]);
    return { ...job, status: "cancelled" };
  }

  stopAll(): void { if (this.beat) clearInterval(this.beat); for (const e of this.jobs.values()) e.stop.abort(); }

  private async quietly(fn: (db: Db) => Promise<unknown>): Promise<void> {
    if (this.db) await fn(this.db).catch((x: Error) => this.log(`background job: the database did not take its state (${x.message})`));
  }
  private save(e: Entry) { return this.quietly((db) => db.query("update ai_jobs set job = $2, beat = now() where id = $1", [e.job.id, JSON.stringify(e.job)])); }

  /** Tell the other servers how the jobs here are doing, and stop those that someone asked another server to stop or
   *  that nobody has asked about, here or there. */
  private async tick(): Promise<void> {
    // only a row that is still running: this may arrive after the job's end has been written
    for (const e of this.jobs.values()) if (e.job.status === "running") {
      let left = Date.now() - e.askedAt > this.leftMs, stop = false;
      await this.quietly(async (db) => {
        const r = await db.query("update ai_jobs set job = $2, beat = now() where id = $1 and job->>'status' = 'running' returning stop, extract(epoch from now() - asked) * 1000 as silent", [e.job.id, JSON.stringify(e.job)]);
        stop = !!r.rows[0]?.stop;
        left &&= !r.rows[0] || Number(r.rows[0].silent) > this.leftMs;
      });
      if ((stop || left) && e.job.status === "running") { e.job.status = "cancelled"; e.stop.abort(); await this.save(e); }
    }
  }

  private sweep(): void {
    const ended = [...this.jobs].filter(([, e]) => e.endedAt).sort((a, b) => b[1].endedAt - a[1].endedAt);
    ended.forEach(([id, e], i) => { if (i >= MAX_ENDED || Date.now() - e.endedAt > KEEP_MS) this.jobs.delete(id); });
  }
}
