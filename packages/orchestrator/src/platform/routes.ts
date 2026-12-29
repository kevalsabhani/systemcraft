// The HTTP API for teams and saved designs. Each route names the role it needs; the store it gets works on the
// caller's own organization only.
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { MeResponse, OrgSettings, Role } from "@systemcraft/shared";
import { checkArchitecture, checkLimit, checkShape, checkText, Invalid } from "../validate";
import type { Auth } from "./auth";
import type { Db } from "./db";
import { networkOf, RateLimiter } from "../limits";
import { allows, OrgStore, type Accounts, type Principal } from "./store";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Body = Record<string, unknown>;
interface Call { p: Principal; store: OrgStore; body: Body; id: (name?: string) => string; req: FastifyRequest }

const uuid = (x: unknown, what: string): string => { if (typeof x !== "string" || !UUID.test(x)) throw new Invalid(`${what} was not found.`, 404); return x; };
const name = (x: unknown, field = "name") => {
  const s = checkText(x, field, 120).replace(/[\u0000-\u001f\u007f<>]/g, "").trim();
  if (!s) throw new Invalid(`${field} is required`);
  return s;
};
const role = (x: unknown): Role => { if (x !== "owner" && x !== "editor" && x !== "viewer") throw new Invalid("role must be owner, editor or viewer"); return x; };
const whole = (x: unknown, field: string, min: number, max: number): number => { if (!Number.isInteger(x) || (x as number) < min || (x as number) > max) throw new Invalid(`${field} must be a whole number from ${min} to ${max}`); return x as number; };

export function platformRoutes(app: FastifyInstance, auth: Auth, accounts: Accounts, db: Db, perMin = 300): void {
  // requests a minute: of one address before it is known who asks, and of one person. A change counts for three, and a
  // download of everything for thirty
  const addresses = new RateLimiter(perMin * 4), people = new RateLimiter(perMin);
  const slower = () => new Invalid("Too many requests. Wait a minute and try again.", 429);
  const enter = async (req: FastifyRequest, cost: number): Promise<Principal | null> => {
    if (!addresses.take(networkOf(req.ip))) throw slower();
    const p = await auth.principal(req);
    if (p && !people.take(p.user.id, cost)) throw slower();
    return p;
  };
  const route = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, need: Role, fn: (c: Call) => Promise<unknown>) =>
    app.route({ method, url, handler: async (req) => {
      const p = await enter(req, method === "GET" ? (url.endsWith("/export") ? 30 : 1) : 3);
      if (!p) throw new Invalid("Sign in first.", 401);
      if (!allows(p.org.role, need)) throw new Invalid(`Only ${need === "owner" ? "an owner" : "an owner or editor"} of ${p.org.name} can do that.`, 403);
      const body = (req.body ?? {}) as Body;
      if (typeof body !== "object" || Array.isArray(body)) throw new Invalid("Send a JSON object.");
      checkShape(body);
      const params = req.params as Record<string, string>;
      return (await fn({ p, store: new OrgStore(db, p), body, id: (n = "id") => uuid(params[n], "That item"), req })) ?? { ok: true };
    } });

  // me and my teams: "viewer" is every member
  app.get("/api/me", async (req): Promise<MeResponse> => {
    const p = await enter(req, 1);
    if (!p) return { accounts: true };
    return { accounts: true, user: { id: p.user.id, name: p.user.name, email: p.user.email }, org: { id: p.org.id, name: p.org.name, role: p.org.role }, orgs: await accounts.orgsOf(p.user.id) };
  });
  route("DELETE", "/api/me", "viewer", async ({ p, body }) => {
    if (body.confirm !== p.user.email) throw new Invalid("Send your email address as confirm to delete your account.");
    await accounts.deleteUser(p);
  });
  route("GET", "/api/me/export", "viewer", ({ p }) => accounts.exportUser(p));
  route("POST", "/api/orgs", "viewer", async ({ p, body }) => ({ id: await accounts.newOrg(p, name(body.name)) }));
  route("POST", "/api/orgs/switch", "viewer", ({ p, body }) => accounts.switchOrg(p, uuid(body.id, "That team")));
  route("POST", "/api/invites/accept", "viewer", async ({ p, body }) => ({ id: await accounts.acceptInvite(p, checkText(body.token, "token", 100)) }));

  // the team
  route("GET", "/api/org", "viewer", async ({ store }): Promise<OrgSettings> => store.settings());
  route("PATCH", "/api/org", "owner", async ({ store, body }) => {
    const now = await store.settings();
    await store.updateSettings({ name: body.name === undefined ? now.name : name(body.name), retentionDays: body.retentionDays === undefined ? now.retentionDays : whole(body.retentionDays, "retentionDays", 1, 3650) });
  });
  route("DELETE", "/api/org", "owner", async ({ p, store, body }) => {
    if (body.confirm !== p.org.name) throw new Invalid("Send the team's name as confirm to delete it with all its designs.");
    await store.deleteOrg();
  });
  route("GET", "/api/org/export", "owner", ({ store }) => store.export());
  route("GET", "/api/org/audit", "owner", async ({ store, req }) => ({ entries: await store.auditLog(checkLimit((req.query as Body).limit)) }));
  route("GET", "/api/org/members", "viewer", async ({ p, store }) => ({ members: await store.members(), invites: allows(p.org.role, "owner") ? await store.invites() : [] }));
  route("PATCH", "/api/org/members/:id", "owner", ({ store, body, id }) => store.setMember(id(), role(body.role)));
  route("DELETE", "/api/org/members/:id", "viewer", async ({ p, store, id }) => {
    if (id() !== p.user.id && !allows(p.org.role, "owner")) throw new Invalid("Only an owner can remove someone else.", 403);
    await store.setMember(id(), null);
  });
  route("POST", "/api/org/invites", "owner", async ({ store, body }) => {
    const email = checkText(body.email, "email", 200).trim().toLowerCase();
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) throw new Invalid("That is not an email address.");
    return { token: await store.invite(email, role(body.role)) };
  });
  route("DELETE", "/api/org/invites/:id", "owner", ({ store, id }) => store.withdrawInvite(id()));

  // projects and designs
  route("GET", "/api/projects", "viewer", async ({ store }) => ({ projects: await store.projects() }));
  route("POST", "/api/projects", "editor", ({ store, body }) => store.createProject(name(body.name)));
  route("PATCH", "/api/projects/:id", "editor", ({ store, body, id }) => store.renameProject(id(), name(body.name)));
  route("DELETE", "/api/projects/:id", "editor", ({ store, id }) => store.deleteProject(id()));
  route("GET", "/api/designs", "viewer", async ({ store }) => ({ designs: await store.designs() }));
  route("POST", "/api/designs", "editor", ({ store, body }) => store.createDesign(uuid(body.projectId, "That project"), name(body.name), checkArchitecture(body.architecture), checkText(body.note, "note", 500, false)));
  route("GET", "/api/designs/:id", "viewer", ({ store, id, req }) => {
    const v = (req.query as Body).version;
    if (v !== undefined && !/^\d{1,6}$/.test(String(v))) throw new Invalid("version must be a number");
    return store.design(id(), v === undefined ? undefined : Number(v));
  });
  route("PUT", "/api/designs/:id", "editor", ({ store, body, id }) => store.saveDesign(id(), whole(body.baseVersion, "baseVersion", 1, 1_000_000), checkArchitecture(body.architecture), checkText(body.note, "note", 500, false)));
  route("PATCH", "/api/designs/:id", "editor", ({ store, body, id }) => {
    if (body.name === undefined && body.projectId === undefined) throw new Invalid("Send a name or a projectId.");
    return store.updateDesign(id(), { name: body.name === undefined ? undefined : name(body.name), projectId: body.projectId === undefined ? undefined : uuid(body.projectId, "That project") });
  });
  route("DELETE", "/api/designs/:id", "editor", ({ store, id }) => store.deleteDesign(id()));
  route("GET", "/api/designs/:id/versions", "viewer", async ({ store, id }) => ({ versions: await store.versions(id()) }));
}
