// Accounts, teams and saved designs over HTTP, on a real Postgres engine. The tenant tests at the end call every
// team route as someone from another team.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { sampleW1 } from "@systemcraft/engine";
import { buildServer } from "../src/server";
import { createTraceStore } from "../src/traces";
import { authConfig, safeReturn } from "../src/platform/auth";
import { contentHash, Accounts, hashToken } from "../src/platform/store";
import { migrate, type Db } from "../src/platform/db";
import { resetMeter } from "../src/meter";
import { FakeProvider, ORIGIN, signIn, testDb } from "./platform-helpers";

const provider = new FakeProvider();
let db: Db, app: FastifyInstance;
type Client = Awaited<ReturnType<typeof signIn>>;
let n = 0;
const person = (name: string) => ({ sub: `${name}-${++n}`, email: `${name}${n}@example.com`.toLowerCase(), name });
const w1 = (patch: object = {}) => ({ ...sampleW1(), ...patch });
const project = async (c: Client) => (await c.call("GET", "/api/projects")).body.projects[0].id as string;
const save = async (c: Client, name = "Shop") => (await c.call("POST", "/api/designs", { projectId: await project(c), name, architecture: w1(), note: "first" })).body;

beforeAll(async () => {
  await provider.start();
  db = await testDb();
  app = await buildServer({ logger: false, db, auth: { issuer: provider.issuer, clientId: "client", clientSecret: "secret", publicUrl: ORIGIN, allowedDomains: [], trustEmail: false }, signInRatePerMin: 0, aiRatePerMin: 0 });
}, 60_000);
afterAll(async () => { await app.close(); await db.close(); await provider.stop(); });
beforeEach(() => { provider.tamper = "none"; resetMeter(); });

/** `who` joins `owner`'s team with this role. */
async function join(owner: Client, role: string) {
  const p = person(role);
  const { token } = (await owner.call("POST", "/api/org/invites", { email: p.email, role })).body;
  const c = await signIn(app, provider, p);
  expect((await c.call("POST", "/api/invites/accept", { token })).status).toBe(200);
  return { ...c, email: p.email };
}

describe("signing in", () => {
  it("makes a session and a team, and signing out ends it", async () => {
    const p = person("Ana"), a = await signIn(app, provider, p, "/?x=1#/d/abc");
    expect(a.response.headers.location).toBe("/?x=1#/d/abc");
    expect(String(a.response.headers["set-cookie"])).toMatch(/sc_session=[\w-]{43}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax/);
    const me = (await a.call("GET", "/api/me")).body;
    expect(me).toMatchObject({ accounts: true, user: { email: p.email }, org: { name: "Ana's team", role: "owner" } });
    // the database never holds a usable token
    expect((await db.query("select token_hash from sessions where token_hash = $1", [a.cookie.split("=")[1]])).rows).toHaveLength(0);
    await a.call("POST", "/auth/logout");
    expect((await a.call("GET", "/api/me")).body).toEqual({ accounts: true });
  });
  it("keeps one account for the same person, also when their address changes", async () => {
    const p = person("Bo");
    const first = (await (await signIn(app, provider, p)).call("GET", "/api/me")).body;
    const again = (await (await signIn(app, provider, { ...p, email: "new@example.com" })).call("GET", "/api/me")).body;
    expect(again.user).toMatchObject({ id: first.user.id, email: "new@example.com" });
    expect(again.orgs).toHaveLength(1);
  });
  it.each(["signature", "nonce", "audience"] as const)("refuses a token with a wrong %s", async (t) => {
    provider.tamper = t;
    const r = await signIn(app, provider, person("Eve"));
    expect(r.response.statusCode).toBe(400);
    expect(r.cookie).toBe("");
  });
  it("refuses a callback this browser did not start", async () => {
    const start = await app.inject("/auth/login");
    const url = provider.authorize(start.headers.location as string);
    expect((await app.inject(url)).statusCode).toBe(400);
    const other = await app.inject("/auth/login");
    expect((await app.inject({ url, headers: { cookie: String(other.headers["set-cookie"]).split(";")[0] } })).statusCode).toBe(400);
  });
  it("ends idle and expired sessions", async () => {
    const a = await signIn(app, provider, person("Ida")), h = hashToken(a.cookie.split("=")[1]);
    await db.query("update sessions set last_seen_at = now() - interval '8 days' where token_hash = $1", [h]);
    expect((await a.call("GET", "/api/projects")).status).toBe(401);
    await db.query("update sessions set last_seen_at = now(), expires_at = now() - interval '1 second' where token_hash = $1", [h]);
    expect((await a.call("GET", "/api/projects")).status).toBe(401);
  });
  it("limits attempts per address and admits only the allowed, verified domains", async () => {
    const strict = await buildServer({ logger: false, db, signInRatePerMin: 6, auth: { issuer: provider.issuer, clientId: "client", clientSecret: "secret", publicUrl: ORIGIN, allowedDomains: ["corp.example"], trustEmail: false } });
    const as = async (p: object) => (await signIn(strict, provider, { ...person("Zed"), ...p })).response.statusCode;
    expect(await as({})).toBe(403);
    expect(await as({ email: "z@corp.example", email_verified: false })).toBe(403);
    expect(await as({ email: "z@corp.example" })).toBe(302);
    expect((await strict.inject("/auth/login")).statusCode).toBe(429);
    await strict.close();
  });
  it("never sends anyone to another site afterwards", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "/a\nb", "javascript:alert(1)", "", null, "/".padEnd(600, "a")]) expect(safeReturn(bad, ORIGIN)).toBe("/");
    expect(safeReturn("/#/d/1", ORIGIN)).toBe("/#/d/1");
  });
  it("will not start half set up or without HTTPS", () => {
    const ok = { OIDC_ISSUER: "https://id.example", OIDC_CLIENT_ID: "c", OIDC_CLIENT_SECRET: "s", PUBLIC_URL: "https://sc.example/x", DATABASE_URL: "postgres://x" };
    expect(authConfig({})).toBeNull();
    expect(authConfig(ok)?.publicUrl).toBe("https://sc.example");
    expect(() => authConfig({ ...ok, PUBLIC_URL: "" })).toThrow("PUBLIC_URL");
    expect(() => authConfig({ ...ok, PUBLIC_URL: "http://10.0.0.1" })).toThrow("https");
  });
});

describe("designs", () => {
  it("keeps every version, and saving the same content twice adds none", async () => {
    const a = await signIn(app, provider, person("Cy")), d = await save(a);
    expect(d).toMatchObject({ name: "Shop", version: 1, summary: { verdict: "FEASIBLE", monthlyCost: 322.15, latencyMs: 127.09 } });
    const url = `/api/designs/${d.id}`;
    expect((await a.call("PUT", url, { baseVersion: 1, architecture: w1() })).body).toEqual({ version: 1, saved: false });
    expect((await a.call("PUT", url, { baseVersion: 1, architecture: w1({ name: "Second" }), note: "renamed" })).body).toEqual({ version: 2, saved: true });
    const v = (await a.call("GET", `${url}/versions`)).body.versions;
    expect(v.map((x: { n: number; note: string }) => [x.n, x.note])).toEqual([[2, "renamed"], [1, "first"]]);
    expect((await a.call("GET", url)).body.architecture.name).toBe("Second");
    const old = (await a.call("GET", `${url}?version=1`)).body;
    expect(old.shownVersion).toBe(1);
    expect(contentHash(old.architecture)).toBe(contentHash(w1()));
  });
  it("does not overwrite what someone else saved in between", async () => {
    const a = await signIn(app, provider, person("Dee")), b = await join(a, "editor"), d = await save(a), url = `/api/designs/${d.id}`;
    expect((await b.call("PUT", url, { baseVersion: 1, architecture: w1({ name: "B" }) })).status).toBe(200);
    const r = await a.call("PUT", url, { baseVersion: 1, architecture: w1({ name: "A" }) });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("saved version 2");
    // two saves at the same moment: one wins
    const both = await Promise.all(["x", "y"].map((name) => a.call("PUT", url, { baseVersion: 2, architecture: w1({ name }) })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
  });
  it("moves, renames and deletes; a project with designs cannot be deleted", async () => {
    const a = await signIn(app, provider, person("Fay")), d = await save(a), first = await project(a);
    const p2 = (await a.call("POST", "/api/projects", { name: "Second" })).body.id;
    expect((await a.call("PATCH", `/api/designs/${d.id}`, { projectId: p2, name: "Moved" })).status).toBe(200);
    expect((await a.call("DELETE", `/api/projects/${p2}`)).status).toBe(409);
    expect((await a.call("DELETE", `/api/projects/${first}`)).status).toBe(200);
    expect((await a.call("DELETE", `/api/designs/${d.id}`)).status).toBe(200);
    expect((await a.call("GET", `/api/designs/${d.id}`)).status).toBe(404);
    expect((await a.call("DELETE", `/api/projects/${p2}`)).status).toBe(409); // the last one stays
  });
  it("refuses malformed input before touching the database", async () => {
    const a = await signIn(app, provider, person("Gil")), projectId = await project(a);
    for (const body of [{}, { projectId, name: " ", architecture: w1() }, { projectId, name: "x", architecture: {} }, { projectId, name: "x".repeat(121), architecture: w1() }]) expect((await a.call("POST", "/api/designs", body)).status).toBeGreaterThanOrEqual(400);
    expect((await a.call("GET", "/api/designs/' or 1=1 --")).status).toBe(404);
    expect((await a.call("GET", "/api/designs")).body.designs).toEqual([]);
  });
});

describe("teams", () => {
  it("lets each role do what it should", async () => {
    const o = await signIn(app, provider, person("Hal")), e = await join(o, "editor"), v = await join(o, "viewer"), d = await save(o);
    expect((await v.call("GET", `/api/designs/${d.id}`)).status).toBe(200);
    expect((await v.call("PUT", `/api/designs/${d.id}`, { baseVersion: 1, architecture: w1({ name: "v" }) })).status).toBe(403);
    expect((await v.call("POST", "/api/ai/advisor", { architecture: w1(), question: "why?" })).status).toBe(403);
    expect((await e.call("PUT", `/api/designs/${d.id}`, { baseVersion: 1, architecture: w1({ name: "e" }) })).status).toBe(200);
    for (const [m, u, b] of [["GET", "/api/org/audit"], ["GET", "/api/org/export"], ["PATCH", "/api/org", { name: "x" }], ["POST", "/api/org/invites", { email: "z@example.com", role: "owner" }], ["DELETE", "/api/org", { confirm: "x" }]] as const) expect((await e.call(m, u, b)).status).toBe(403);
    const mine = (await e.call("GET", "/api/me")).body.user.id;
    expect((await e.call("PATCH", `/api/org/members/${mine}`, { role: "owner" })).status).toBe(403);
  });
  it("only lets the invited, verified address in, once", async () => {
    const o = await signIn(app, provider, person("Ivy")), guest = person("Jo");
    const { token } = (await o.call("POST", "/api/org/invites", { email: guest.email.toUpperCase(), role: "viewer" })).body;
    expect((await (await signIn(app, provider, person("Mal"))).call("POST", "/api/invites/accept", { token })).status).toBe(403);
    expect((await (await signIn(app, provider, { ...guest, sub: "imposter", email_verified: false })).call("POST", "/api/invites/accept", { token })).status).toBe(403);
    const g = await signIn(app, provider, guest);
    expect((await g.call("POST", "/api/invites/accept", { token })).status).toBe(200);
    expect((await g.call("POST", "/api/invites/accept", { token })).status).toBe(404);
  });
  it("cuts a removed member off at once, and keeps the last owner", async () => {
    const o = await signIn(app, provider, person("Kai")), e = await join(o, "editor"), d = await save(o);
    const ids = (await o.call("GET", "/api/org/members")).body.members as { userId: string; email: string }[];
    const id = (email: string) => ids.find((m) => m.email === email)!.userId;
    expect((await o.call("DELETE", `/api/org/members/${id(e.email)}`)).status).toBe(200);
    expect((await e.call("GET", `/api/designs/${d.id}`)).status).toBe(404);
    const me = (await o.call("GET", "/api/me")).body.user.id;
    expect((await o.call("DELETE", `/api/org/members/${me}`)).status).toBe(409);
    expect((await o.call("PATCH", `/api/org/members/${me}`, { role: "viewer" })).status).toBe(409);
  });
  it("writes down who did what", async () => {
    const o = await signIn(app, provider, person("Lee")), d = await save(o);
    await o.call("POST", "/api/ai/advisor", { architecture: w1(), question: "What limits this design?" });
    await o.call("DELETE", `/api/designs/${d.id}`);
    const log = (await o.call("GET", "/api/org/audit")).body.entries;
    expect(log.map((x: { action: string }) => x.action)).toEqual(["design.delete", "ai.advisor", "design.create", "org.create"]);
  });
  it("exports and deletes a team and an account", async () => {
    const o = await signIn(app, provider, person("Max")), e = await join(o, "editor"); await save(o);
    const x = (await o.call("GET", "/api/org/export")).body;
    expect(x.versions[0].doc.nodes).toHaveLength(w1().nodes.length);
    const email = (await o.call("GET", "/api/me")).body.user.email;
    expect((await o.call("DELETE", "/api/me", { confirm: email })).status).toBe(409); // e would be left without an owner
    expect((await o.call("DELETE", "/api/org", { confirm: "wrong" })).status).toBe(400);
    expect((await o.call("DELETE", "/api/org", { confirm: "Max's team" })).status).toBe(200);
    expect((await db.query("select 1 from designs where org_id = $1", [x.organization.id])).rows).toHaveLength(0);
    expect((await e.call("GET", "/api/me")).body.org.name).toBe("editor's team"); // still has their own
    expect((await o.call("DELETE", "/api/me", { confirm: email })).status).toBe(200);
    expect((await db.query("select 1 from users where email = $1", [email])).rows).toHaveLength(0);
  });
});

describe("AI for signed-in people", () => {
  it("shows an AI run to the team and to nobody else", async () => {
    const o = await signIn(app, provider, person("Nia")), v = await join(o, "viewer"), x = await signIn(app, provider, person("Oz"));
    const { aiRunId } = (await o.call("POST", "/api/ai/advisor", { architecture: w1(), question: "What limits this design?" })).body;
    expect((await v.call("GET", `/api/ai-runs/${aiRunId}`)).body.steps.length).toBeGreaterThan(1);
    expect((await x.call("GET", `/api/ai-runs/${aiRunId}`)).status).toBe(404);
    const forged = await app.inject({ url: `/api/ai-runs/${aiRunId}`, headers: { "x-session-id": `user:${(await o.call("GET", "/api/me")).body.user.id}` } });
    expect(forged.statusCode).toBe(404);
  });
  it("lets anyone use the AI with their own key, signed in or not, and refuses a viewer", async () => {
    const o = await signIn(app, provider, person("Lou")), v = await join(o, "viewer");
    const ask = { architecture: w1(), question: "What limits this design?" };
    expect((await v.call("POST", "/api/ai/advisor", ask)).status).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/ai/advisor", payload: ask })).statusCode).toBe(200);
  });
  it("runs the Architect in the background, for its owner only", async () => {
    const o = await signIn(app, provider, person("Pat")), x = await signIn(app, provider, person("Quin"));
    const start = await o.call("POST", "/api/ai/jobs/architect", { architecture: w1() });
    expect(start.status).toBe(202);
    const url = `/api/ai/jobs/${start.body.id}`;
    expect((await x.call("GET", url)).status).toBe(404);
    expect((await x.call("DELETE", url)).status).toBe(404);
    let job = start.body;
    for (let i = 0; i < 200 && job.status === "running"; i++) { await new Promise((r) => setTimeout(r, 50)); job = (await o.call("GET", url)).body; }
    expect(job).toMatchObject({ status: "done", result: { result: { verdict: "FEASIBLE" } } });
    expect(job.progress.length).toBeGreaterThan(1);
  });
});

describe("keeping tenants apart", () => {
  // every route of routes.ts that takes an id or a body naming one; `ID` is replaced by the other team's
  it("answers 'not found' to every request for another team's things, and changes nothing", async () => {
    const o = await signIn(app, provider, person("Rae")), x = await signIn(app, provider, person("Sly")), d = await save(o), pid = await project(o);
    const orgId = (await o.call("GET", "/api/me")).body.org.id, uid = (await o.call("GET", "/api/me")).body.user.id;
    await o.call("POST", "/api/org/invites", { email: "t@example.com", role: "viewer" });
    const inv = (await o.call("GET", "/api/org/members")).body.invites[0].id;
    const before = JSON.stringify({ ...(await o.call("GET", "/api/org/export")).body, exportedAt: 0, audit: 0 });
    const mine = await save(x, "Mine");
    const attempts: [Parameters<Client["call"]>[0], string, unknown?][] = [
      ["GET", `/api/designs/${d.id}`], ["GET", `/api/designs/${d.id}?version=1`], ["GET", `/api/designs/${d.id}/versions`],
      ["PUT", `/api/designs/${d.id}`, { baseVersion: 1, architecture: w1({ name: "stolen" }) }], ["PATCH", `/api/designs/${d.id}`, { name: "stolen" }], ["DELETE", `/api/designs/${d.id}`],
      ["POST", "/api/designs", { projectId: pid, name: "planted", architecture: w1() }], ["PATCH", `/api/designs/${mine.id}`, { projectId: pid }],
      ["PATCH", `/api/projects/${pid}`, { name: "stolen" }], ["DELETE", `/api/projects/${pid}`],
      ["PATCH", `/api/org/members/${uid}`, { role: "viewer" }], ["DELETE", `/api/org/members/${uid}`], ["DELETE", `/api/org/invites/${inv}`],
      ["POST", "/api/orgs/switch", { id: orgId }],
    ];
    for (const [m, u, b] of attempts) expect([m, u, (await x.call(m, u, b)).status]).toEqual([m, u, 404]);
    for (const u of ["/api/designs", "/api/projects", "/api/org/members", "/api/org/audit", "/api/org/export", "/api/org", "/api/traces"]) {
      const text = JSON.stringify((await x.call("GET", u)).body);
      for (const secret of [d.id, pid, orgId, uid]) expect(text).not.toContain(secret);
    }
    expect(JSON.stringify({ ...(await o.call("GET", "/api/org/export")).body, exportedAt: 0, audit: 0 })).toBe(before);
  });
  it("refuses every team route without a session, and every change from another site", async () => {
    const o = await signIn(app, provider, person("Tess")), d = await save(o);
    const routes = app.printRoutes({ commonPrefix: false });
    expect(routes).toContain("/api/designs");
    for (const [method, url] of [["GET", "/api/designs"], ["GET", `/api/designs/${d.id}`], ["POST", "/api/designs"], ["DELETE", "/api/org"], ["GET", "/api/org/export"], ["DELETE", "/api/me"]] as const) expect((await app.inject({ method, url, headers: { origin: ORIGIN } })).statusCode).toBe(401);
    for (const origin of ["https://evil.example", "null"]) expect((await o.call("DELETE", `/api/designs/${d.id}`, undefined, { origin })).status).toBe(403);
    expect((await app.inject({ method: "DELETE", url: `/api/designs/${d.id}`, headers: { cookie: o.cookie } })).statusCode).toBe(403);
    expect((await o.call("GET", `/api/designs/${d.id}`)).status).toBe(200);
  });
  it("cannot store a design in another team's project even if the code asked it to", async () => {
    const o = await signIn(app, provider, person("Uma")), x = await signIn(app, provider, person("Vic"));
    const org = (await x.call("GET", "/api/me")).body.org.id;
    await expect(db.query("insert into designs (id, org_id, project_id, name, head) values (gen_random_uuid(), $1, $2, 'x', 1)", [org, await project(o)])).rejects.toThrow(/foreign key/);
  });
});

describe("housekeeping", () => {
  it("works out saved designs again when prices or formulas change, and says what they were", async () => {
    const o = await signIn(app, provider, person("Xia")), d = await save(o), url = `/api/designs/${d.id}`;
    await db.query("update design_versions set summary = jsonb_set(jsonb_set(summary, '{modelVersion}', '\"m-old\"'), '{monthlyCost}', '300') where design_id = $1", [d.id]);
    expect(await new Accounts(db).revalue()).toBe(1);
    expect((await o.call("GET", url)).body).toMatchObject({ summary: { monthlyCost: 300 }, now: { monthlyCost: 322.15 } });
    expect(await new Accounts(db).revalue()).toBe(0);
    await o.call("PUT", url, { baseVersion: 1, architecture: w1({ name: "again" }) });
    expect((await o.call("GET", url)).body.now).toBeUndefined();
  });
  it("removes AI history after each team's own time", async () => {
    const o = await signIn(app, provider, person("Wes")), org = (await o.call("GET", "/api/me")).body.org.id;
    await o.call("PATCH", "/api/org", { retentionDays: 10 });
    const add = (days: number, orgId: string | null) => db.query("insert into traces (id, kind, at, org_id, summary) values (gen_random_uuid(), 't', now() - make_interval(days => $1::int), $2, 'old')", [days, orgId]);
    await add(11, org); await add(9, org); await add(91, null); await add(20, null);
    await new Accounts(db).purge(); await (await createTraceStore(() => {}, db)).purge!(30);
    const left = (await db.query("select org_id from traces where summary = 'old'")).rows;
    expect(left).toHaveLength(2);
  });
  it("applies migrations once, and refuses a database from a newer version", async () => {
    await migrate(db);
    await db.query("insert into schema_migrations (n) values (999)");
    await expect(migrate(db)).rejects.toThrow("newer");
    await db.query("delete from schema_migrations where n = 999");
  });
});
