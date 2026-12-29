// What people and operators can do with accounts: take their data, delete it, sign out everywhere, be shut out; and the
// limits and the rollback of the database behind it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { sampleW1 } from "@systemcraft/engine";
import { admin } from "../src/admin";
import { authConfig } from "../src/platform/auth";
import { migrate, migrationsForTest, purgeShared, type Db } from "../src/platform/db";
import { buildServer } from "../src/server";
import { FakeProvider, ORIGIN, signIn, testDb } from "./platform-helpers";

const provider = new FakeProvider();
let db: Db, app: FastifyInstance, logged = "", n = 0;
const auth = () => ({ issuer: provider.issuer, clientId: "client", clientSecret: "secret", publicUrl: ORIGIN, allowedDomains: [], trustEmail: false });
const person = (name: string) => ({ sub: `${name}-${++n}`, email: `${name}${n}@example.com`.toLowerCase(), name });
const enter = (p: ReturnType<typeof person>, on = app) => signIn(on, provider, p);
type Client = Awaited<ReturnType<typeof signIn>>;
const count = async (sql: string, ...params: unknown[]) => Number((await db.query(`select count(*)::int as n from ${sql}`, params)).rows[0].n);
const create = async (c: Client, architecture: unknown = sampleW1()) => c.call("POST", "/api/designs", { projectId: (await c.call("GET", "/api/projects")).body.projects[0].id, name: "Shop", architecture });

beforeAll(async () => {
  await provider.start();
  db = await testDb();
  app = await buildServer({ logger: { level: "info", stream: { write: (l) => { logged += l; } } }, db, auth: auth(), signInRatePerMin: 0, accountRatePerMin: 0 });
}, 60_000);
afterAll(async () => { await app.close(); await db.close(); await provider.stop(); });

describe("a person's own data", () => {
  it("downloads as one file, with nothing of others in it", async () => {
    const p = person("ana"), a = await enter(p), other = await enter(person("bo"));
    await create(a); await create(other);
    const id = (await a.call("GET", "/api/me")).body.user.id;
    await db.query("insert into traces (id, kind, session_id, summary) values (gen_random_uuid(), 'ai.advisor', $1, 'my question')", [`user:${id}`]);
    const mine = (await a.call("GET", "/api/me/export")).body;
    expect(mine.account).toMatchObject({ email: p.email, name: "ana" });
    expect(mine.signIns).toHaveLength(1);
    expect(mine.savedVersions).toMatchObject([{ design: "Shop", version: 1 }]);
    expect(mine.aiHistory).toMatchObject([{ summary: "my question" }]);
    expect(JSON.stringify(mine)).not.toMatch(/bo\d+@example|token/);
  });
  it("goes with the account: history, costs, jobs and the address in the team's activity", async () => {
    const owner = await enter(person("cy")), p = person("di");
    const { token } = (await owner.call("POST", "/api/org/invites", { email: p.email, role: "editor" })).body;
    const d = await enter(p);
    await d.call("POST", "/api/invites/accept", { token });
    const id = (await d.call("GET", "/api/me")).body.user.id, who = `user:${id}`;
    await owner.call("PATCH", `/api/org/members/${id}`, { role: "viewer" });
    await db.query("insert into ai_calls (id, session, tokens, usd, input, output, open) values (gen_random_uuid(), $1, 0, 0.1, 1, 1, false)", [who]);
    await db.query("insert into ai_jobs (id, owner, job) values ($1, $2, '{}')", [`job_${id}`, who]);
    expect((await d.call("DELETE", "/api/me", { confirm: p.email })).status).toBe(200);
    expect(await count("ai_calls where session = $1", who) + await count("ai_jobs where owner = $1", who) + await count("sign_ins where email = $1", p.email) + await count("sessions where user_id = $1", id)).toBe(0);
    const activity = JSON.stringify((await owner.call("GET", "/api/org/audit")).body);
    expect(activity).not.toContain(p.email);
    expect(activity).toContain("deleted user as editor");
  });
  it("someone who only claims an address cannot clear what is kept about its owner", async () => {
    const owner = await enter(person("pam")), p = person("quinn");
    await owner.call("POST", "/api/org/invites", { email: p.email, role: "editor" });
    const { org } = (await owner.call("GET", "/api/me")).body;
    await db.query("insert into audit (id, org_id, actor, action, target) values (gen_random_uuid(), $1, 'pam', 'member.role', $2)", [org.id, `${p.email} as viewer`]);
    const claims = await signIn(app, provider, { ...p, sub: "someone-else", email_verified: false });
    expect((await claims.call("DELETE", "/api/me", { confirm: p.email })).status).toBe(200);
    expect(await count("invites where email = $1", p.email)).toBe(1);
    expect(JSON.stringify((await owner.call("GET", "/api/org/audit")).body)).toContain(p.email);
  });
  it("leaving a team ends access to it, and the person has a team of their own", async () => {
    const owner = await enter(person("ed")), p = person("flo");
    const { token } = (await owner.call("POST", "/api/org/invites", { email: p.email, role: "editor" })).body;
    const f = await enter(p), own = (await f.call("GET", "/api/me")).body.org.id;
    await f.call("POST", "/api/invites/accept", { token });
    const me = (await f.call("GET", "/api/me")).body;
    expect((await f.call("DELETE", `/api/org/members/${me.user.id}`)).status).toBe(200);
    expect((await f.call("GET", "/api/me")).body.org.id).toBe(own);
  });
});

describe("shutting out", () => {
  it("signing out everywhere ends every session of that person only", async () => {
    const p = person("gus"), here = await enter(p), there = await enter(p), other = await enter(person("hal"));
    expect((await here.call("POST", "/auth/logout", { everywhere: true })).status).toBe(200);
    for (const c of [here, there]) expect((await c.call("GET", "/api/me")).body.user).toBeUndefined();
    expect((await other.call("GET", "/api/me")).body.user).toBeDefined();
  });
  it("an operator blocks an address, sees the attempt, and lets it in again", async () => {
    const p = person("ivy"), i = await enter(p), said: string[] = [], run = (...a: string[]) => admin(db, a, (l) => said.push(l));
    expect(await run("block", p.email.toUpperCase())).toBe(0);
    expect((await i.call("GET", "/api/me")).body.user).toBeUndefined();
    const again = await enter(p);
    expect(again.response.statusCode).toBe(403);
    expect(again.cookie).toBe("");
    await run("sign-ins", p.email);
    expect(said.at(-2)).toContain("refused (blocked)");
    expect(said.at(-1)).toContain("ok");
    await run("unblock", p.email);
    expect((await (await enter(p)).call("GET", "/api/me")).body.user.email).toBe(p.email);
    expect(await run("block", "nobody@example.com")).toBe(1);
    expect(await run("nonsense")).toBe(2);
  });
  it("does not trust addresses from a provider that is open to everyone", () => {
    const env = { OIDC_CLIENT_ID: "c", OIDC_CLIENT_SECRET: "s", PUBLIC_URL: "https://sc.example", DATABASE_URL: "postgres://x", OIDC_TRUST_EMAIL: "on" };
    for (const t of ["common", "organizations", "consumers", "9188040d-6c67-4c5b-b112-36a304b66dad"]) expect(() => authConfig({ ...env, OIDC_ISSUER: `https://login.microsoftonline.com/${t}/v2.0` })).toThrow("OIDC_TRUST_EMAIL");
    expect(() => authConfig({ ...env, OIDC_ISSUER: "https://accounts.google.com" })).toThrow("OIDC_TRUST_EMAIL");
    expect(authConfig({ ...env, OIDC_ISSUER: "https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0" })?.trustEmail).toBe(true);
  });
  it("the log holds no sign-in code, state, invitation or address", async () => {
    logged = "";
    const p = person("jo");
    await enter(p);
    provider.tamper = "nonce"; await enter(person("kim")); provider.tamper = "none";
    await app.inject("/auth/login?return=/%23invite=SECRETINVITE");
    expect(logged).toContain("/auth/callback");
    expect(logged).toContain("sign-in failed");
    expect(logged).not.toMatch(/code=|state=|SECRETINVITE|remoteAddress|@example\.com/);
  });
});

describe("limits", () => {
  it("slows one person down, not the others, and a full download costs more", async () => {
    const slow = await buildServer({ logger: false, db, auth: auth(), signInRatePerMin: 0, accountRatePerMin: 40 });
    const a = await enter(person("lea"), slow), b = await enter(person("max"), slow);
    expect((await a.call("GET", "/api/me/export")).status).toBe(200);
    expect((await a.call("GET", "/api/me/export")).status).toBe(429);
    expect((await b.call("GET", "/api/me")).status).toBe(200);
    await slow.close();
  });
  it("limits one design, and all a team has stored", async () => {
    const a = await enter(person("noa")), w = sampleW1();
    const big = { ...w, nodes: w.nodes.map((x, i) => (i ? x : { ...x, config: { ...x.config, note: "x".repeat(1_000_001) } })) };
    expect((await create(a, big)).status).toBe(413);
    const d = (await create(a)).body;
    expect((await db.query("select bytes from design_versions where design_id = $1", [d.id])).rows[0].bytes).toBeGreaterThan(500);
    await db.query("update design_versions set bytes = 200000000 where design_id = $1", [d.id]);
    const full = await a.call("PUT", `/api/designs/${d.id}`, { baseVersion: 1, architecture: { ...w, name: "Two" } });
    expect(full.status).toBe(409);
    expect(full.body.error).toContain("200 MB");
    expect((await a.call("GET", `/api/designs/${d.id}`)).body.version).toBe(1);
  });
});

describe("the database", () => {
  it("removes old sign-ins, activity, AI costs and jobs", async () => {
    const a = await enter(person("oz")), { user, org } = (await a.call("GET", "/api/me")).body;
    await db.query("update sign_ins set at = now() - interval '91 days' where user_id = $1", [user.id]);
    await db.query("update audit set at = now() - interval '366 days' where org_id = $1", [org.id]);
    await db.query("insert into ai_calls (id, at, session, tokens, usd, input, output, open) values (gen_random_uuid(), now() - interval '91 days', 'old', 0, 0, 0, 0, false)");
    const { Accounts } = await import("../src/platform/store");
    await new Accounts(db).purge(); await purgeShared(db);
    expect(await count("sign_ins where user_id = $1", user.id) + await count("audit where org_id = $1", org.id) + await count("ai_calls where session = 'old'")).toBe(0);
  });
  it("lets the release before run on a newer schema only when that schema says so", async () => {
    const other = await testDb(), top = migrationsForTest.length, said: string[] = [];
    await other.query("insert into schema_migrations (n, oldest) values ($1, $2)", [top + 1, top]);
    await migrate(other, (m) => said.push(m));
    expect(said.join()).toContain("newer release");
    await other.query("update schema_migrations set oldest = $1 where n = $1", [top + 1]);
    await expect(migrate(other)).rejects.toThrow("newer than this server knows");
    await other.close();
  });
  it("migrations only add, so that an update can be taken back", () => {
    for (const sql of migrationsForTest.slice(5).flat()) {
      expect(sql, sql).not.toMatch(/\b(?:drop|rename|truncate)\b|alter\s+column|set\s+not\s+null/i);
      if (/add column/i.test(sql) && /not null/i.test(sql)) expect(sql, sql).toMatch(/default/i);
    }
  });
});
