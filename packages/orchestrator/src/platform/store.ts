// All reads and writes of accounts, teams and designs. This is where tenants are kept apart: every method of OrgStore
// uses the organization it was made for, which comes from the caller's membership and never from the request.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { stamped } from "@systemcraft/knowledge";
import type { Architecture, AuditEntry, DesignSummary, DesignVersion, Member, OrgInfo, Project, Role, SavedDesign, VersionSummary } from "@systemcraft/shared";
import { modelVersion, runEngine } from "@systemcraft/engine";
import { Invalid } from "../validate";
import type { Db, Queryable, Row } from "./db";

export interface User { id: string; email: string; emailVerified: boolean; name: string }
/** Who is calling: a signed-in user, acting in one organization. */
export interface Principal { user: User; org: { id: string; name: string; role: Role }; tokenHash: string }

export const SESSION_DAYS = 30;
export const SESSION_IDLE_DAYS = 7;
const INVITE_DAYS = 7;
/** A deleted design can be brought back by an operator until then. */
const DELETED_DAYS = 30;
const SIGN_IN_DAYS = 90, AUDIT_DAYS = 365;
/** one design as JSON, all versions of one design, and everything a team has stored */
const MAX_DESIGN_BYTES = 1_000_000, MAX_VERSIONS = 1_000, MAX_TEAM_BYTES = 200_000_000;
const MAX_DESIGNS = 2_000, MAX_PROJECTS = 200, MAX_MEMBERS = 500, MAX_ORGS_PER_USER = 20;

export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const iso = (d: unknown) => (d instanceof Date ? d : new Date(String(d))).toISOString();
const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
export const allows = (have: Role, need: Role) => RANK[have] >= RANK[need];
const gone = (what: string) => new Invalid(`${what} was not found.`, 404);

/** The same content gives the same hash, whatever order its keys are in. */
export function contentHash(doc: unknown): string {
  // the same design written in another file format is still the same design
  if (doc && typeof doc === "object" && "schemaVersion" in doc) { const { schemaVersion: _format, ...rest } = doc; doc = rest; }
  const sorted = (x: unknown): unknown => Array.isArray(x) ? x.map(sorted)
    : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : x;
  return createHash("sha256").update(JSON.stringify(sorted(doc))).digest("hex").slice(0, 16);
}

/** What the engine said when the version was saved, so that lists need no re-run and later price changes show. */
function summarise(a: Architecture): VersionSummary {
  const r = runEngine(a, { skipReliability: true });
  return { runId: r.runId, verdict: r.verdict, monthlyCost: r.monthlyCost.value, latencyMs: r.latency.mean.value, profile: a.profile, modelVersion: modelVersion(a.profile), components: a.nodes.length };
}

async function audit(q: Queryable, orgId: string, user: User, action: string, target = ""): Promise<void> {
  await q.query("insert into audit (id, org_id, user_id, actor, action, target) values ($1,$2,$3,$4,$5,$6)", [randomUUID(), orgId, user.id, user.email, action, target.slice(0, 300)]);
}

/** The person may not use this server: an operator has blocked them. */
export class Blocked extends Error { constructor() { super("blocked"); } }

// ---------------- accounts (not tied to one organization) ----------------

export class Accounts {
  constructor(private db: Db) {}

  /** Create or refresh the user after a sign-in, and start a session. Returns the cookie's token. */
  async signIn(p: { issuer: string; subject: string; email: string; emailVerified: boolean; name: string }, network = ""): Promise<string> {
    const token = await this.db.tx(async (q) => {
      const { rows: [u] } = await q.query(
        `insert into users (id, issuer, subject, email, email_verified, name) values ($1,$2,$3,$4,$5,$6)
         on conflict (issuer, subject) do update set email = excluded.email, email_verified = excluded.email_verified, name = excluded.name returning id, blocked_at`,
        [randomUUID(), p.issuer, p.subject, p.email, p.emailVerified, p.name]);
      await q.query("insert into sign_ins (id, user_id, email, network, ok, reason) values ($1,$2,$3,$4,$5,$6)", [randomUUID(), u.id, p.email, network, !u.blocked_at, u.blocked_at ? "blocked" : ""]);
      if (u.blocked_at) return null; // not an error, which would undo the record of it
      const user: User = { id: u.id, email: p.email, emailVerified: p.emailVerified, name: p.name };
      let org = (await q.query("select org_id from members where user_id = $1 order by joined_at limit 1", [u.id])).rows[0]?.org_id as string | undefined;
      org ??= await this.createOrg(q, user, `${p.name}'s team`.slice(0, 120));
      const token = newToken();
      await q.query(`insert into sessions (token_hash, user_id, org_id, expires_at) values ($1,$2,$3, now() + make_interval(days => $4::int))`, [hashToken(token), u.id, org, SESSION_DAYS]);
      return token;
    });
    if (!token) throw new Blocked();
    return token;
  }

  /** Someone the provider vouched for, but this server's settings keep out. */
  async refused(email: string, network: string, reason: string): Promise<void> {
    await this.db.query("insert into sign_ins (id, email, network, ok, reason) values ($1,$2,$3,false,$4)", [randomUUID(), email.slice(0, 320), network, reason]);
  }

  /** For an operator (admin.ts). Every account with this address: ends its sessions and keeps it out, or lets it in again. */
  async block(email: string, on: boolean): Promise<number> {
    return this.db.tx(async (q) => {
      const { rows } = await q.query(`update users set blocked_at = ${on ? "coalesce(blocked_at, now())" : "null"} where lower(email) = lower($1) returning id`, [email]);
      if (on) for (const u of rows) await q.query("delete from sessions where user_id = $1", [u.id]);
      return rows.length;
    });
  }
  async signIns(email: string | null, limit = 50): Promise<{ at: string; email: string; network: string; ok: boolean; reason: string }[]> {
    return (await this.db.query("select at, email, network, ok, reason from sign_ins where $1::text is null or lower(email) = lower($1) order by at desc limit $2", [email, limit])).rows
      .map((r) => ({ at: iso(r.at), email: r.email, network: r.network, ok: r.ok, reason: r.reason }));
  }

  private async createOrg(q: Queryable, user: User, name: string): Promise<string> {
    const id = randomUUID();
    await q.query("insert into orgs (id, name) values ($1,$2)", [id, name]);
    await q.query("insert into members (org_id, user_id, role) values ($1,$2,'owner')", [id, user.id]);
    await q.query("insert into projects (id, org_id, name) values ($1,$2,'Designs')", [randomUUID(), id]);
    await audit(q, id, user, "org.create", name);
    return id;
  }

  /** The caller behind a session token, with their role read afresh, so a removed member loses access at once. */
  async principal(token: string): Promise<Principal | null> {
    const h = hashToken(token);
    const { rows: [r] } = await this.db.query(
      `select u.id, u.email, u.email_verified, u.name, m.org_id, m.role, o.name as org_name, s.last_seen_at < now() - interval '5 minutes' as stale
         from sessions s join users u on u.id = s.user_id
         left join lateral (select * from members m where m.user_id = s.user_id order by (m.org_id = s.org_id) desc nulls last, m.joined_at limit 1) m on true
         left join orgs o on o.id = m.org_id
        where s.token_hash = $1 and u.blocked_at is null and s.expires_at > now() and s.last_seen_at > now() - make_interval(days => $2::int)`, [h, SESSION_IDLE_DAYS]);
    if (!r) return null;
    const user: User = { id: r.id, email: r.email, emailVerified: r.email_verified, name: r.name };
    if (r.stale) await this.db.query("update sessions set last_seen_at = now() where token_hash = $1", [h]);
    if (!r.org_id) { // removed from their last organization: give them their own again
      await this.db.tx((q) => this.createOrg(q, user, `${user.name}'s team`.slice(0, 120)));
      return this.principal(token);
    }
    return { user, org: { id: r.org_id, name: r.org_name, role: r.role }, tokenHash: h };
  }

  async signOut(token: string): Promise<void> { await this.db.query("delete from sessions where token_hash = $1", [hashToken(token)]); }
  async signOutEverywhere(p: Principal): Promise<void> { await this.db.query("delete from sessions where user_id = $1", [p.user.id]); }

  /** Everything held about one person, in one file: for themselves. A team's designs belong to the team, so of those it
   *  names only the versions this person saved. */
  async exportUser(p: Principal): Promise<Record<string, unknown>> {
    const id = p.user.id, all = async (sql: string, who = id) => (await this.db.query(sql, [who])).rows;
    return {
      exportedAt: new Date().toISOString(),
      account: (await all("select id, issuer, subject, email, email_verified, name, created_at from users where id = $1"))[0],
      teams: await this.orgsOf(id),
      sessions: await all("select created_at, last_seen_at, expires_at from sessions where user_id = $1 order by created_at"),
      signIns: await all("select at, network, ok, reason from sign_ins where user_id = $1 order by at"),
      invitations: await all("select o.name as team, i.role, i.created_at, i.expires_at from invites i join orgs o on o.id = i.org_id where i.email = lower($1)", p.user.emailVerified ? p.user.email : ""),
      savedVersions: await all("select o.name as team, d.name as design, v.n as version, v.note, v.created_at from design_versions v join designs d on d.id = v.design_id join orgs o on o.id = v.org_id where v.created_by = $1 order by v.created_at"),
      activity: await all("select o.name as team, a.at, a.action, a.target from audit a join orgs o on o.id = a.org_id where a.user_id = $1 order by a.at"),
      aiHistory: await all("select kind, at, run_id, summary, payload from traces where session_id = $1 order by at", `user:${id}`),
      aiCosts: await all("select at, input, output, usd from ai_calls where session = $1 order by at", `user:${id}`),
    };
  }

  async orgsOf(userId: string): Promise<OrgInfo[]> {
    return (await this.db.query("select o.id, o.name, m.role from members m join orgs o on o.id = m.org_id where m.user_id = $1 order by m.joined_at", [userId])).rows
      .map((r) => ({ id: r.id, name: r.name, role: r.role }));
  }

  async switchOrg(p: Principal, orgId: string): Promise<void> {
    const { rows } = await this.db.query(
      "update sessions set org_id = $3 where token_hash = $1 and exists (select 1 from members where org_id = $3 and user_id = $2) returning org_id", [p.tokenHash, p.user.id, orgId]);
    if (!rows.length) throw gone("That team");
  }

  async newOrg(p: Principal, name: string): Promise<string> {
    if ((await this.orgsOf(p.user.id)).length >= MAX_ORGS_PER_USER) throw new Invalid(`You can belong to at most ${MAX_ORGS_PER_USER} teams.`, 409);
    return this.db.tx(async (q) => {
      const id = await this.createOrg(q, p.user, name);
      await q.query("update sessions set org_id = $2 where token_hash = $1", [p.tokenHash, id]);
      return id;
    });
  }

  /** The invitation must be for the address the identity provider vouches for, so a forwarded link is of no use. */
  async acceptInvite(p: Principal, token: string): Promise<string> {
    return this.db.tx(async (q) => {
      const { rows: [i] } = await q.query("select id, org_id, email, role from invites where token_hash = $1 and expires_at > now() for update", [hashToken(token)]);
      if (!i) throw new Invalid("This invitation has expired or was already used. Ask for a new one.", 404);
      if (!p.user.emailVerified || i.email !== p.user.email.toLowerCase()) throw new Invalid("This invitation is for another email address. Sign in with the address it was made for.", 403);
      await q.query("insert into members (org_id, user_id, role) values ($1,$2,$3) on conflict do nothing", [i.org_id, p.user.id, i.role]);
      await q.query("delete from invites where id = $1", [i.id]);
      await q.query("update sessions set org_id = $2 where token_hash = $1", [p.tokenHash, i.org_id]);
      await audit(q, i.org_id, p.user, "member.join", i.role);
      return i.org_id as string;
    });
  }

  /** Delete the account, and the teams nobody else is in. Refused while others depend on it as their only owner. */
  async deleteUser(p: Principal): Promise<void> {
    await this.db.tx(async (q) => {
      const mine = (await q.query("select org_id, role from members where user_id = $1", [p.user.id])).rows;
      for (const m of mine) {
        await q.query("select 1 from orgs where id = $1 for update", [m.org_id]);
        const others = (await q.query("select role from members where org_id = $1 and user_id <> $2", [m.org_id, p.user.id])).rows;
        if (!others.length) await dropOrg(q, m.org_id);
        else if (m.role === "owner" && !others.some((o) => o.role === "owner")) throw new Invalid("You are the only owner of a team that has other members. Make someone else an owner first.", 409);
      }
      // their address also stands in what others did to them: "ana@example.com as editor"
      await q.query("update audit set actor = 'deleted user' where user_id = $1", [p.user.id]);
      // only when the address is proven theirs: anyone can state someone else's
      if (p.user.emailVerified) {
        await q.query("update audit set target = replace(target, $1, 'deleted user') where action like 'member.%' and split_part(target, ' ', 1) = $1", [p.user.email]);
        await q.query("delete from invites where email = lower($1)", [p.user.email]);
        await q.query("delete from sign_ins where lower(email) = lower($1) and user_id is null", [p.user.email]);
      }
      const who = `user:${p.user.id}`;
      await q.query("delete from traces where session_id = $1", [who]);
      await q.query("delete from ai_calls where session = $1", [who]);
      await q.query("delete from ai_jobs where owner = $1", [who]);
      await q.query("delete from users where id = $1", [p.user.id]);
    });
  }

  /** After a deploy: work out again every saved design whose prices or formulas have changed since it was saved. */
  async revalue(): Promise<number> {
    let last = "00000000-0000-0000-0000-000000000000", changed = 0;
    for (;;) {
      const { rows } = await this.db.query(
        `select d.id, d.org_id, d.head, d.now, v.doc, v.summary from designs d join design_versions v on v.design_id = d.id and v.n = d.head
          where d.id > $1 and d.deleted_at is null order by d.id limit 20`, [last]);
      if (!rows.length) return changed;
      last = rows[rows.length - 1].id;
      for (const r of rows) {
        const current = modelVersion(r.doc.profile);
        if ((r.now ?? r.summary).modelVersion === current) continue;
        // back on the version it was saved with (after a rollback): nothing to show
        const next = r.summary.modelVersion === current ? null : summarise(r.doc);
        await this.db.query("update designs set now = $4 where id = $1 and org_id = $2 and head = $3", [r.id, r.org_id, r.head, next && JSON.stringify(next)]);
        changed++;
      }
      await new Promise((r) => setTimeout(r, 20)); // requests come first
    }
  }

  /** Nightly: old AI traces (each team's own setting), ended sessions, spent invitations, designs deleted long ago. */
  async purge(): Promise<void> {
    await this.db.query("delete from traces t using orgs o where t.org_id = o.id and t.at < now() - make_interval(days => o.retention_days)");
    await this.db.query("delete from sessions where expires_at < now() or last_seen_at < now() - make_interval(days => $1::int)", [SESSION_IDLE_DAYS]);
    await this.db.query("delete from invites where expires_at < now()");
    await this.db.query("delete from sign_ins where at < now() - make_interval(days => $1::int)", [SIGN_IN_DAYS]);
    await this.db.query("delete from audit where at < now() - make_interval(days => $1::int)", [AUDIT_DAYS]);
    await this.db.query("delete from designs where deleted_at < now() - make_interval(days => $1::int)", [DELETED_DAYS]);
  }
}

async function dropOrg(q: Queryable, orgId: string): Promise<void> {
  // what a member's own key has spent today still counts towards their own limit
  await q.query("update ai_calls set org_id = null where org_id = $1", [orgId]);
  await q.query("delete from traces where org_id = $1", [orgId]);
  await q.query("delete from designs where org_id = $1", [orgId]); // before its projects, which they refer to
  await q.query("delete from orgs where id = $1", [orgId]);
}

// ---------------- one organization's data ----------------

export class OrgStore {
  private org: string;
  constructor(private db: Db, private p: Principal) { this.org = p.org.id; }
  private log(q: Queryable, action: string, target = "") { return audit(q, this.org, this.p.user, action, target); }
  record(action: string, target = "") { return this.log(this.db, action, target); }

  // ---- projects ----
  async projects(): Promise<Project[]> {
    return (await this.db.query(
      `select p.id, p.name, count(d.id)::int as designs from projects p left join designs d on d.project_id = p.id and d.org_id = p.org_id and d.deleted_at is null
        where p.org_id = $1 group by p.id order by p.created_at`, [this.org])).rows.map((r) => ({ id: r.id, name: r.name, designs: r.designs }));
  }
  async createProject(name: string): Promise<Project> {
    return this.db.tx(async (q) => {
      await this.room(q, "projects", MAX_PROJECTS);
      const id = randomUUID();
      await q.query("insert into projects (id, org_id, name) values ($1,$2,$3)", [id, this.org, name]);
      await this.log(q, "project.create", name);
      return { id, name, designs: 0 };
    });
  }
  async renameProject(id: string, name: string): Promise<void> {
    await this.db.tx(async (q) => {
      if (!(await q.query("update projects set name = $3 where id = $1 and org_id = $2 returning id", [id, this.org, name])).rows.length) throw gone("That project");
      await this.log(q, "project.rename", name);
    });
  }
  async deleteProject(id: string): Promise<void> {
    await this.db.tx(async (q) => {
      const { rows: [r] } = await q.query("select name from projects where id = $1 and org_id = $2 for update", [id, this.org]);
      if (!r) throw gone("That project");
      if ((await q.query("select 1 from designs where project_id = $1 and org_id = $2 and deleted_at is null limit 1", [id, this.org])).rows.length) throw new Invalid("Move or delete this project's designs first.", 409);
      if ((await q.query("select count(*)::int as n from projects where org_id = $1", [this.org])).rows[0].n < 2) throw new Invalid("A team keeps at least one project.", 409);
      await q.query("delete from designs where project_id = $1 and org_id = $2", [id, this.org]); // those already deleted
      await q.query("delete from projects where id = $1 and org_id = $2", [id, this.org]);
      await this.log(q, "project.delete", r.name);
    });
  }
  /** Locks the organization's row, so that two requests at once cannot both take the last place. */
  private async room(q: Queryable, table: "projects" | "designs" | "members", max: number): Promise<void> {
    await q.query("select 1 from orgs where id = $1 for update", [this.org]);
    if ((await q.query(`select count(*)::int as n from ${table} where org_id = $1`, [this.org])).rows[0].n >= max) throw new Invalid(`A team can have at most ${max} ${table}.`, 409);
  }

  // ---- designs ----
  private static readonly LIST = `select d.id, d.project_id, d.name, d.head, d.updated_at, d.now, v.summary, u.name as by_name
    from designs d join design_versions v on v.design_id = d.id and v.org_id = d.org_id and v.n = d.head left join users u on u.id = v.created_by`;
  private toSummary = (r: Row): DesignSummary => ({ id: r.id, projectId: r.project_id, name: r.name, version: r.head, updatedAt: iso(r.updated_at), updatedBy: r.by_name ?? "a former member", summary: r.summary, ...(r.now ? { now: r.now } : {}) });

  async designs(): Promise<DesignSummary[]> {
    return (await this.db.query(`${OrgStore.LIST} where d.org_id = $1 and d.deleted_at is null order by d.updated_at desc`, [this.org])).rows.map(this.toSummary);
  }
  async design(id: string, version?: number): Promise<SavedDesign> {
    const { rows: [r] } = await this.db.query(`${OrgStore.LIST} where d.org_id = $1 and d.id = $2 and d.deleted_at is null`, [this.org, id]);
    if (!r) throw gone("That design");
    const { rows: [v] } = await this.db.query("select n, doc from design_versions where org_id = $1 and design_id = $2 and n = $3", [this.org, id, version ?? r.head]);
    if (!v) throw gone("That version");
    return { ...this.toSummary(r), shownVersion: v.n, architecture: v.doc };
  }
  async createDesign(projectId: string, name: string, doc: Architecture, note: string): Promise<DesignSummary> {
    const id = randomUUID();
    await this.db.tx(async (q) => {
      await this.room(q, "designs", MAX_DESIGNS);
      if (!(await q.query("select 1 from projects where id = $1 and org_id = $2", [projectId, this.org])).rows.length) throw gone("That project");
      await q.query("insert into designs (id, org_id, project_id, name, head) values ($1,$2,$3,$4,1)", [id, this.org, projectId, name]);
      await this.addVersion(q, id, 1, doc, note);
      await this.log(q, "design.create", name);
    });
    return this.design(id).then(({ architecture: _a, shownVersion: _v, ...s }) => s);
  }
  private async addVersion(q: Queryable, id: string, n: number, doc: Architecture, note: string): Promise<void> {
    const text = JSON.stringify(stamped(doc)), bytes = Buffer.byteLength(text);
    if (bytes > MAX_DESIGN_BYTES) throw new Invalid(`A saved design can be at most ${MAX_DESIGN_BYTES / 1e6} MB.`, 413);
    if (n > MAX_VERSIONS) throw new Invalid(`A design can have at most ${MAX_VERSIONS} versions. Save it as a new design.`, 409);
    await q.query("select 1 from orgs where id = $1 for update", [this.org]);
    if ((await q.query("select coalesce(sum(bytes), 0)::float8 as used from design_versions where org_id = $1", [this.org])).rows[0].used + bytes > MAX_TEAM_BYTES)
      throw new Invalid(`${this.p.org.name} has used its ${MAX_TEAM_BYTES / 1e6} MB of storage. Delete designs you no longer need: their space is free after ${DELETED_DAYS} days.`, 409);
    await q.query("insert into design_versions (design_id, org_id, n, hash, doc, note, summary, created_by, bytes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [id, this.org, n, contentHash(doc), text, note, JSON.stringify(summarise(doc)), this.p.user.id, bytes]);
  }
  /**
   * Save a new version. `base` is the version the caller started from: when someone else has saved since, nothing is
   * written and the caller is told, so no one's work is overwritten unseen.
   */
  async saveDesign(id: string, base: number, doc: Architecture, note: string): Promise<{ version: number; saved: boolean }> {
    return this.db.tx(async (q) => {
      await q.query("select 1 from orgs where id = $1 for update", [this.org]); // the team first, as everywhere, so that no two requests wait for each other
      const { rows: [d] } = await q.query("select name, head from designs where id = $1 and org_id = $2 and deleted_at is null for update", [id, this.org]);
      if (!d) throw gone("That design");
      const { rows: [h] } = await q.query("select v.hash, u.name as by_name from design_versions v left join users u on u.id = v.created_by where v.design_id = $1 and v.org_id = $2 and v.n = $3", [id, this.org, d.head]);
      if (h.hash === contentHash(doc)) return { version: d.head, saved: false };
      if (d.head !== base) throw new Invalid(`${h.by_name ?? "Someone"} saved version ${d.head} after you opened version ${base}. Open the latest version, or save yours as a new design.`, 409);
      const n = d.head + 1;
      await this.addVersion(q, id, n, doc, note);
      await q.query("update designs set head = $3, now = null, updated_at = now() where id = $1 and org_id = $2", [id, this.org, n]);
      await this.log(q, "design.save", `${d.name} v${n}`);
      return { version: n, saved: true };
    });
  }
  async updateDesign(id: string, change: { name?: string; projectId?: string }): Promise<void> {
    await this.db.tx(async (q) => {
      if (change.projectId && !(await q.query("select 1 from projects where id = $1 and org_id = $2", [change.projectId, this.org])).rows.length) throw gone("That project");
      const { rows: [d] } = await q.query("update designs set name = coalesce($3, name), project_id = coalesce($4::uuid, project_id), updated_at = now() where id = $1 and org_id = $2 and deleted_at is null returning name",
        [id, this.org, change.name ?? null, change.projectId ?? null]);
      if (!d) throw gone("That design");
      await this.log(q, change.projectId ? "design.move" : "design.rename", d.name);
    });
  }
  async deleteDesign(id: string): Promise<void> {
    await this.db.tx(async (q) => {
      const { rows: [d] } = await q.query("update designs set deleted_at = now() where id = $1 and org_id = $2 and deleted_at is null returning name", [id, this.org]);
      if (!d) throw gone("That design");
      await this.log(q, "design.delete", d.name);
    });
  }
  async versions(id: string): Promise<DesignVersion[]> {
    const { rows } = await this.db.query(
      `select v.n, v.hash, v.note, v.summary, v.created_at, u.name as by_name from design_versions v
         join designs d on d.id = v.design_id and d.org_id = v.org_id and d.deleted_at is null left join users u on u.id = v.created_by
        where v.org_id = $1 and v.design_id = $2 order by v.n desc limit 200`, [this.org, id]);
    if (!rows.length) throw gone("That design");
    return rows.map((r) => ({ n: r.n, hash: r.hash, note: r.note, summary: r.summary, at: iso(r.created_at), by: r.by_name ?? "a former member" }));
  }

  // ---- members ----
  async members(): Promise<Member[]> {
    return (await this.db.query("select u.id, u.name, u.email, m.role from members m join users u on u.id = m.user_id where m.org_id = $1 order by m.joined_at", [this.org])).rows
      .map((r) => ({ userId: r.id, name: r.name, email: r.email, role: r.role }));
  }
  /** `role: null` removes the member. The last owner cannot be removed or lowered. */
  async setMember(userId: string, role: Role | null): Promise<void> {
    await this.db.tx(async (q) => {
      await q.query("select 1 from orgs where id = $1 for update", [this.org]);
      const { rows: [m] } = await q.query("select m.role, u.email from members m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2", [this.org, userId]);
      if (!m) throw gone("That member");
      if (m.role === "owner" && role !== "owner" && (await q.query("select count(*)::int as n from members where org_id = $1 and role = 'owner'", [this.org])).rows[0].n < 2) throw new Invalid("A team needs at least one owner.", 409);
      if (role) await q.query("update members set role = $3 where org_id = $1 and user_id = $2", [this.org, userId, role]);
      else await q.query("delete from members where org_id = $1 and user_id = $2", [this.org, userId]);
      await this.log(q, role ? "member.role" : "member.remove", role ? `${m.email} → ${role}` : m.email);
    });
  }
  async invites(): Promise<{ id: string; email: string; role: Role; expiresAt: string }[]> {
    return (await this.db.query("select id, email, role, expires_at from invites where org_id = $1 and expires_at > now() order by created_at", [this.org])).rows
      .map((r) => ({ id: r.id, email: r.email, role: r.role, expiresAt: iso(r.expires_at) }));
  }
  /** Returns the token once; only its hash is kept. */
  async invite(email: string, role: Role): Promise<string> {
    return this.db.tx(async (q) => {
      await this.room(q, "members", MAX_MEMBERS);
      await q.query("delete from invites where org_id = $1 and email = $2", [this.org, email]);
      if ((await q.query("select count(*)::int as n from invites where org_id = $1", [this.org])).rows[0].n >= 100) throw new Invalid("Too many open invitations. Withdraw some first.", 409);
      const token = newToken();
      await q.query("insert into invites (id, org_id, email, role, token_hash, created_by, expires_at) values ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7::int))",
        [randomUUID(), this.org, email, role, hashToken(token), this.p.user.id, INVITE_DAYS]);
      await this.log(q, "member.invite", `${email} as ${role}`);
      return token;
    });
  }
  async withdrawInvite(id: string): Promise<void> {
    await this.db.tx(async (q) => {
      const { rows: [i] } = await q.query("delete from invites where id = $1 and org_id = $2 returning email", [id, this.org]);
      if (!i) throw gone("That invitation");
      await this.log(q, "member.invite_withdrawn", i.email);
    });
  }

  // ---- the organization ----
  async settings(): Promise<{ id: string; name: string; retentionDays: number }> {
    const { rows: [o] } = await this.db.query("select name, retention_days from orgs where id = $1", [this.org]);
    return { id: this.org, name: o.name, retentionDays: o.retention_days };
  }
  async updateSettings(s: { name: string; retentionDays: number }): Promise<void> {
    await this.db.tx(async (q) => {
      await q.query("update orgs set name = $2, retention_days = $3 where id = $1", [this.org, s.name, s.retentionDays]);
      await this.log(q, "org.settings", `AI history kept ${s.retentionDays} days`);
    });
  }
  async auditLog(limit: number): Promise<AuditEntry[]> {
    return (await this.db.query("select at, actor, action, target from audit where org_id = $1 order by at desc limit $2", [this.org, limit])).rows
      .map((r) => ({ at: iso(r.at), actor: r.actor, action: r.action, target: r.target }));
  }
  /** Everything held about the organization, in one file. */
  async export(): Promise<Record<string, unknown>> {
    const all = async (sql: string) => (await this.db.query(sql, [this.org])).rows;
    const out = {
      exportedAt: new Date().toISOString(), organization: await this.settings(), members: await this.members(), projects: await this.projects(),
      designs: await all("select id, project_id, name, head, updated_at from designs where org_id = $1 and deleted_at is null order by updated_at"),
      versions: await all("select v.design_id, v.n, v.hash, v.note, v.summary, v.doc, v.created_at from design_versions v join designs d on d.id = v.design_id and d.deleted_at is null where v.org_id = $1 order by v.design_id, v.n"),
      aiTraces: await all("select kind, at, run_id, summary, payload from traces where org_id = $1 order by at"),
      audit: await this.auditLog(100_000),
    };
    await this.record("org.export");
    return out;
  }
  async deleteOrg(): Promise<void> { await this.db.tx((q) => dropOrg(q, this.org)); }
}
