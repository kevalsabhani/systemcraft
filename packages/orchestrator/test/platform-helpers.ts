// A Postgres for the tests (PGlite in the process, or a real server with TEST_DATABASE_URL) and a stand-in OpenID
// Connect provider that signs real tokens. No network beyond this machine, and no AI calls.
import { createHash, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { PGlite } from "@electric-sql/pglite";
import { connect, migrate, type Db } from "../src/platform/db";

export async function testDb(): Promise<Db> {
  let db: Db;
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    const name = `t_${randomUUID().replace(/-/g, "")}`;
    const admin = await connect(url); await admin.query(`create database ${name}`); await admin.close();
    const u = new URL(url); u.pathname = `/${name}`; db = await connect(u.href);
  } else {
    const lite = await PGlite.create();
    db = { query: (s, p) => lite.query(s, p) as never, tx: (fn) => lite.transaction((t) => fn({ query: (s, p) => t.query(s, p) as never })) as never, close: () => lite.close() };
  }
  await migrate(db);
  return db;
}

export interface Person { sub: string; email: string; name?: string; email_verified?: boolean }

/** A provider where the next person to sign in is `who`, and whose ID token can be tampered with. */
export class FakeProvider {
  who: Person = { sub: "1", email: "a@example.com" };
  tamper: "none" | "signature" | "nonce" | "audience" = "none";
  private key = generateKeyPairSync("rsa", { modulusLength: 2048 });
  private codes = new Map<string, { nonce: string; challenge: string; who: Person }>();
  private server!: Server;
  issuer = "";
  async start() {
    this.server = createServer((req, res) => {
      const json = (x: unknown, code = 200) => { res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(x)); };
      if (req.url === "/.well-known/openid-configuration") return json({ issuer: this.issuer, authorization_endpoint: `${this.issuer}/authorize`, token_endpoint: `${this.issuer}/token`, jwks_uri: `${this.issuer}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] });
      if (req.url === "/jwks") return json({ keys: [{ ...this.key.publicKey.export({ format: "jwk" }), kid: "k", alg: "RS256", use: "sig" }] });
      if (req.url?.startsWith("/authorize?")) return res.writeHead(302, { location: new URL(req.url, this.issuer).searchParams.get("redirect_uri")!.replace(/\/auth\/callback$/, "") + this.authorize(this.issuer + req.url) }).end();
      let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => {
        const f = new URLSearchParams(b), c = this.codes.get(f.get("code") ?? "");
        this.codes.delete(f.get("code") ?? "");
        if (!c || createHash("sha256").update(f.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return json({ error: "invalid_grant" }, 400);
        const now = Math.floor(Date.now() / 1000), part = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
        const head = `${part({ alg: "RS256", kid: "k" })}.${part({ iss: this.issuer, aud: this.tamper === "audience" ? "someone-else" : "client", iat: now, exp: now + 300, nonce: this.tamper === "nonce" ? "other" : c.nonce, email_verified: true, ...c.who })}`;
        const signer = this.tamper === "signature" ? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey : this.key.privateKey;
        return json({ access_token: "x", token_type: "bearer", expires_in: 300, id_token: `${head}.${createSign("RSA-SHA256").update(head).sign(signer).toString("base64url")}` });
      });
    });
    await new Promise<void>((d) => this.server.listen(0, "127.0.0.1", d));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop() { return new Promise((d) => this.server.close(d)); }
  /** What the provider's own page does: check the person, then send them back with a code. */
  authorize(location: string): string {
    const q = new URL(location).searchParams, code = randomUUID();
    this.codes.set(code, { nonce: q.get("nonce")!, challenge: q.get("code_challenge")!, who: this.who });
    return `/auth/callback?code=${code}&state=${q.get("state")}`;
  }
}

export const ORIGIN = "http://localhost:8080";
const cookiesOf = (h: unknown) => (Array.isArray(h) ? h : [String(h ?? "")]).map((c: string) => c.split(";")[0]);

/** Sign in as `who` through the whole flow; the client it returns sends the session cookie and the page's origin. */
export async function signIn(app: FastifyInstance, provider: FakeProvider, who: Person, back = "/") {
  provider.who = who;
  const start = await app.inject(`/auth/login?return=${encodeURIComponent(back)}`);
  const cb = await app.inject({ url: provider.authorize(start.headers.location as string), headers: { cookie: cookiesOf(start.headers["set-cookie"]).join("; ") } });
  const cookie = cookiesOf(cb.headers["set-cookie"]).find((c) => c.startsWith("sc_session=")) ?? "";
  const call = async (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await app.inject({ method, url, headers: { cookie, origin: ORIGIN, ...headers }, ...(body === undefined ? {} : { payload: body as object }) });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: r.statusCode, body: (r.headers["content-type"]?.toString().includes("json") ? r.json() : r.body) as any, headers: r.headers };
  };
  return { call, cookie, response: cb };
}
