// The Postgres connection and the schema. Two implementations of Db: pg in production, and PGlite (Postgres in the
// process) in the tests, so that both run the same SQL.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Row = Record<string, any>;
export interface Queryable { query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }> }
export interface Db extends Queryable {
  /** all or nothing: an error thrown by `fn` undoes everything it did */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** The database did not answer, as opposed to refusing a statement: a failed or lost connection, or a server that is
 *  starting, stopping or full. (Postgres codes of class 08, 57P0x and 53300, and the network's own.) */
export function databaseDown(e: unknown): boolean {
  const x = e as { code?: unknown; message?: unknown; errors?: unknown[] } | null;
  if (!x || typeof x !== "object") return false;
  if (Array.isArray(x.errors) && x.errors.some(databaseDown)) return true; // Node tries several addresses at once
  return (typeof x.code === "string" && /^(?:08\w{3}|57P0\d|53300|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(x.code))
    || /^(?:Connection terminated|timeout exceeded when trying to connect|Client has encountered a connection error|Cannot use a pool after calling end)/.test(String(x.message ?? ""));
}

/**
 * TLS follows the connection string: sslmode=require and stricter check the server's certificate (a private CA goes
 * in NODE_EXTRA_CA_CERTS), and sslmode=no-verify encrypts without checking it.
 */
export async function connect(url: string, log: (m: string) => void = console.log): Promise<Db> {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000, statement_timeout: 30_000 });
  pool.on("error", (e) => log(`postgres: an idle connection failed (${e.message})`)); // without this, it ends the process
  return {
    query: (sql, params) => pool.query(sql, params),
    async tx(fn) {
      const c = await pool.connect();
      let broken: Error | undefined;
      try {
        await c.query("begin");
        const out = await fn(c);
        await c.query("commit");
        return out;
      } catch (e) {
        await c.query("rollback").catch((x: Error) => { broken = x; });
        throw e;
      } finally { c.release(broken); }
    },
    close: () => pool.end(),
  };
}

/**
 * Applied in order, once each. Never edit one that has shipped: add another.
 * Only add: a new table, or a column that may be empty or has a default. The release before then still runs on the new
 * schema, so an update can be taken back. To remove or rename something, stop using it in one release and remove it in
 * a later one, and raise OLDEST to the migration that last release knows.
 * Rows that belong to an organization carry org_id, and references between them include it, so a row cannot point at
 * another organization's row even if a check in the code is missed.
 */
const MIGRATIONS: string[][] = [
  [
    `create table if not exists traces (
      id uuid primary key, kind text not null, at timestamptz not null default now(),
      run_id text, session_id text, summary text not null, payload jsonb)`,
    `create index if not exists traces_at_idx on traces (at desc)`,
    `alter table traces add column if not exists org_id uuid`,
    `create index if not exists traces_org_idx on traces (org_id, at desc)`,
    `create index if not exists traces_ai_run_idx on traces ((payload->>'aiRunId'))`,
  ],
  [
    `create table users (
      id uuid primary key, issuer text not null, subject text not null, email text not null, email_verified boolean not null,
      name text not null, created_at timestamptz not null default now(), unique (issuer, subject))`,
    `create table orgs (
      id uuid primary key, name text not null, created_at timestamptz not null default now(),
      llm_daily_usd numeric(10, 2), retention_days int not null default 90)`,
    `create table members (
      org_id uuid not null references orgs on delete cascade, user_id uuid not null references users on delete cascade,
      role text not null check (role in ('owner', 'editor', 'viewer')), joined_at timestamptz not null default now(),
      primary key (org_id, user_id))`,
    `create index members_user_idx on members (user_id)`,
    `create table sessions (
      token_hash text primary key, user_id uuid not null references users on delete cascade,
      org_id uuid references orgs on delete set null,
      created_at timestamptz not null default now(), last_seen_at timestamptz not null default now(), expires_at timestamptz not null)`,
    `create table invites (
      id uuid primary key, org_id uuid not null references orgs on delete cascade, email text not null,
      role text not null check (role in ('owner', 'editor', 'viewer')), token_hash text not null unique,
      created_by uuid references users on delete set null, created_at timestamptz not null default now(), expires_at timestamptz not null)`,
    `create table projects (
      id uuid primary key, org_id uuid not null references orgs on delete cascade, name text not null,
      created_at timestamptz not null default now(), unique (id, org_id))`,
    `create index projects_org_idx on projects (org_id)`,
    `create table designs (
      id uuid primary key, org_id uuid not null references orgs on delete cascade, project_id uuid not null,
      name text not null, head int not null, updated_at timestamptz not null default now(), deleted_at timestamptz,
      unique (id, org_id), foreign key (project_id, org_id) references projects (id, org_id))`,
    `create index designs_org_idx on designs (org_id, updated_at desc)`,
    `create table design_versions (
      design_id uuid not null, org_id uuid not null, n int not null, hash text not null, doc jsonb not null,
      note text not null default '', summary jsonb not null,
      created_by uuid references users on delete set null, created_at timestamptz not null default now(),
      primary key (design_id, n), foreign key (design_id, org_id) references designs (id, org_id) on delete cascade)`,
    `create table audit (
      id uuid primary key, org_id uuid not null references orgs on delete cascade, at timestamptz not null default clock_timestamp(),
      user_id uuid references users on delete set null, actor text not null, action text not null, target text not null default '')`,
    `create index audit_org_idx on audit (org_id, at desc)`,
  ],
  // the latest version worked out again after prices or formulas changed
  [`alter table designs add column now jsonb`],
  // shared by all servers: what AI calls cost, for the daily limits, and the state of background jobs
  [
    `create table ai_calls (
      id uuid primary key, at timestamptz not null default now(), session text not null, org_id uuid,
      tokens int not null, usd double precision not null, input int not null, output int not null, open boolean not null)`,
    `create index ai_calls_at_idx on ai_calls (at)`,
    `create index ai_calls_session_idx on ai_calls (session)`,
    `create table ai_jobs (
      id text primary key, owner text not null, job jsonb not null, stop boolean not null default false,
      beat timestamptz not null default now())`,
  ],
  [
    // when the person last asked how their job is getting on: a job nobody waits for is stopped
    `alter table ai_jobs add column asked timestamptz not null default now()`,
  ],
  [
    // someone an operator has shut out: their row stays, so that signing in again does not make a new account
    `alter table users add column blocked_at timestamptz`,
    // who signed in, and who the sign-in provider vouched for but was refused
    `create table sign_ins (
      id uuid primary key, at timestamptz not null default now(), user_id uuid references users on delete cascade,
      email text not null, network text not null, ok boolean not null, reason text not null default '')`,
    `create index sign_ins_at_idx on sign_ins (at)`,
    `create index sign_ins_user_idx on sign_ins (user_id, at desc)`,
    // the size of each version as stored, for the limit of a team
    `alter table design_versions add column bytes int not null default 0`,
    `update design_versions set bytes = pg_column_size(doc)`,
    `create index design_versions_org_idx on design_versions (org_id)`,
    `alter table schema_migrations add column oldest int`,
  ],
];
/** the oldest schema whose release still runs on this one (releases before 6 refuse any newer schema) */
const OLDEST = 6;
export const migrationsForTest = MIGRATIONS;

/** Nightly, with or without accounts: what AI calls cost and background jobs, after their time. */
export async function purgeShared(db: Db): Promise<void> {
  await db.query("delete from ai_calls where at < now() - interval '90 days'");
  await db.query("delete from ai_jobs where beat < now() - interval '1 hour'");
}

export async function migrate(db: Db, log: (m: string) => void = () => {}): Promise<void> {
  await db.tx(async (q) => {
    await q.query("select pg_advisory_xact_lock(727274)"); // two servers starting together
    await q.query("create table if not exists schema_migrations (n int primary key, at timestamptz not null default now())");
    const done = Number((await q.query("select coalesce(max(n), 0)::int as n from schema_migrations")).rows[0].n);
    if (done > MIGRATIONS.length) {
      // a newer release was here and has been taken back: go on when it left the schema fit for this one
      const oldest = Number((await q.query("select oldest from schema_migrations where n = $1", [done])).rows[0]?.oldest ?? Infinity);
      if (oldest <= MIGRATIONS.length) { log(`database: schema ${done} is from a newer release, which this one can work with`); return; }
      throw new Error(`the database is at schema ${done}, newer than this server knows (${MIGRATIONS.length}): deploy the newer version`);
    }
    for (let i = done; i < MIGRATIONS.length; i++) {
      for (const sql of MIGRATIONS[i]) await q.query(sql);
      await q.query("insert into schema_migrations (n) values ($1)", [i + 1]);
      log(`database: applied migration ${i + 1}`);
    }
    await q.query("update schema_migrations set oldest = $2 where n = $1", [MIGRATIONS.length, OLDEST]);
  });
}
