// The daily limits for several servers: with a database, every call is a row there, so all servers count against the same
// limit. A row is written before its call starts, at its estimate, and changed to what the call used when it ends. A call
// whose server died keeps its estimate, as in the file ledger. A lock for each person makes the check and the row one step.
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { loadLedger, type Spend } from "./ledger";
import type { Db, Queryable } from "./platform/db";
import type { Payer, Reserved, Verdict } from "./meter";

const TODAY = "at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'";
const KEEP_DAYS = 90;

export class SharedMeter {
  constructor(private db: Db, private log: (m: string) => void = () => {}) {}

  /** Carry over what this server's file ledger had already counted today, once. */
  async open(file: string): Promise<void> {
    let spent = new Map<string, Spend>();
    try { spent = loadLedger(file).people; } catch (e) { this.log(`spend ledger: ${file} could not be read (${(e as Error).message})`); }
    await this.db.tx(async (q) => {
      const mark = `file:${hostname()}:${file}`;
      await this.lock(q, mark);
      await q.query(`delete from ai_calls where at < now() - interval '${KEEP_DAYS} days'`);
      if (!spent.size || (await q.query(`select 1 from ai_calls where session = $1 and ${TODAY}`, [mark])).rows.length) return;
      for (const [who, s] of [[mark, { inputTokens: 0, outputTokens: 0, usd: 0 }] as const, ...spent])
        await q.query("insert into ai_calls (id, session, tokens, usd, input, output, open) values ($1, $2, 0, $3, $4, $5, false)", [randomUUID(), who, s.usd, s.inputTokens, s.outputTokens]);
    });
    this.log("spend ledger: in the database, shared by all servers");
  }

  private lock(q: Queryable, who: string) { return q.query("select pg_advisory_xact_lock(727275, hashtext($1))", [who]); }

  /** Today's settled calls and the estimates of those in progress, without the call `except`. */
  private async used(q: Queryable, who: string, except?: string): Promise<number> {
    return (await q.query(`select coalesce(sum(usd), 0)::float8 as usd from ai_calls where session = $1 and ${TODAY} and id is distinct from $2::uuid`, [who, except ?? null])).rows[0].usd;
  }

  async check(p: Payer, soFarUsd: number, id?: string): Promise<Verdict> {
    return (await this.used(this.db, p.who, id)) + soFarUsd >= p.dailyUsd ? { ok: false, code: "limit" } : { ok: true };
  }

  async reserve(p: Payer, usd: number): Promise<Reserved> {
    return this.db.tx(async (q) => {
      await this.lock(q, p.who);
      if ((await this.used(q, p.who)) + usd > p.dailyUsd) return { ok: false as const, code: "limit" as const };
      const id = randomUUID();
      await q.query("insert into ai_calls (id, session, org_id, tokens, usd, input, output, open) values ($1, $2, $3, 0, $4, 0, 0, true)", [id, p.who, p.org ?? null, usd]);
      return { ok: true as const, id };
    });
  }

  async settle(id: string, used: Spend): Promise<void> {
    await this.db.query("update ai_calls set open = false, input = $2, output = $3, usd = $4 where id = $1 and open", [id, used.inputTokens, used.outputTokens, used.usd]);
  }

  async spentBy(who: string): Promise<Spend> {
    return (await this.db.query(`select coalesce(sum(input), 0)::float8 as "inputTokens", coalesce(sum(output), 0)::float8 as "outputTokens", coalesce(sum(usd), 0)::float8 as usd from ai_calls where session = $1 and ${TODAY} and not open`, [who])).rows[0] as Spend;
  }

  async spentByAll(): Promise<number> {
    return (await this.db.query(`select coalesce(sum(usd), 0)::float8 as usd from ai_calls where ${TODAY} and not open`)).rows[0].usd;
  }
}
