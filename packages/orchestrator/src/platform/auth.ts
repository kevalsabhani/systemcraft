// Sign-in with OpenID Connect (Google, Microsoft Entra ID, Okta, Auth0, Cognito, Keycloak…): the authorization code
// flow with PKCE, state and nonce. The browser only ever holds a random session token in an HttpOnly cookie.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import * as oidc from "openid-client";
import { Invalid } from "../validate";
import { networkOf } from "../limits";
import { count } from "../metrics";
import { Blocked, SESSION_DAYS, type Accounts, type Principal } from "./store";

export interface AuthConfig {
  issuer: string; clientId: string; clientSecret: string;
  /** the address people open, for example https://systemcraft.example.com */
  publicUrl: string;
  /** only these email domains may sign in; empty = anyone the identity provider lets in */
  allowedDomains: string[];
  /** treat every address from this provider as verified (a company's own provider that sends no email_verified) */
  trustEmail: boolean;
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/** Providers where anyone can have an account. Microsoft's shared ones let a stranger's own directory state any address,
 *  so an address from them proves nothing. */
const OPEN_TO_ALL = /^https:\/\/(?:login\.microsoftonline\.com\/(?:common|organizations|consumers|9188040d-6c67-4c5b-b112-36a304b66dad)(?:\/|$)|login\.live\.com|accounts\.google\.com)/i;

/** Reads the settings. Null when accounts are off; an error when they are half set up, rather than running without them. */
export function authConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig | null {
  if (!env.OIDC_ISSUER && !env.OIDC_CLIENT_ID && !env.OIDC_CLIENT_SECRET) return null;
  const missing = ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "PUBLIC_URL", "DATABASE_URL"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`accounts need ${missing.join(", ")} as well`);
  for (const k of ["PUBLIC_URL", "OIDC_ISSUER"] as const) {
    const u = new URL(env[k]!);
    if (u.protocol !== "https:" && !LOCAL.test(u.hostname)) throw new Error(`${k} must start with https:// (sign-in over plain HTTP would expose sessions)`);
  }
  if (env.OIDC_TRUST_EMAIL === "on" && OPEN_TO_ALL.test(env.OIDC_ISSUER!)) throw new Error("OIDC_TRUST_EMAIL=on is only for a provider of your own: with this one, anyone could sign in with someone else's address. Remove it, or set OIDC_ISSUER to your own directory");
  return {
    issuer: env.OIDC_ISSUER!, clientId: env.OIDC_CLIENT_ID!, clientSecret: env.OIDC_CLIENT_SECRET!, publicUrl: new URL(env.PUBLIC_URL!).origin,
    allowedDomains: (env.OIDC_ALLOWED_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean), trustEmail: env.OIDC_TRUST_EMAIL === "on",
  };
}

export function readCookie(req: FastifyRequest, name: string): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Only a path on this site, so a crafted link cannot send someone elsewhere after they sign in. */
export function safeReturn(x: unknown, origin: string): string {
  if (typeof x !== "string" || x.length > 500 || !/^\/(?![/\\])[\x21-\x7e]*$/.test(x)) return "/";
  try { const u = new URL(x, origin); return u.origin === origin ? u.pathname + u.search + u.hash : "/"; } catch { return "/"; }
}

export class Auth {
  private secure: boolean;
  private cookie: string;
  private provider: Promise<oidc.Configuration> | null = null;
  constructor(private cfg: AuthConfig, private accounts: Accounts) {
    this.secure = cfg.publicUrl.startsWith("https:");
    // the __Host- prefix makes browsers refuse a cookie set by a sibling subdomain
    this.cookie = this.secure ? "__Host-sc_session" : "sc_session";
  }

  private discover(): Promise<oidc.Configuration> {
    this.provider ??= (async () => {
      const execute = [oidc.enableNonRepudiationChecks]; // check the ID token's signature as well as where it came from
      if (this.cfg.issuer.startsWith("http:")) execute.push(oidc.allowInsecureRequests); // localhost only, see authConfig
      return oidc.discovery(new URL(this.cfg.issuer), this.cfg.clientId, this.cfg.clientSecret, undefined, { execute });
    })().catch((e) => { this.provider = null; throw e; });
    return this.provider;
  }

  private setCookie(reply: FastifyReply, name: string, value: string, path: string, maxAge: number) {
    const was = reply.getHeader("set-cookie");
    const next = `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${this.secure ? "; Secure" : ""}`;
    reply.header("set-cookie", was ? [...(Array.isArray(was) ? was : [String(was)]), next] : next);
  }

  /**
   * Who is calling, or null. A request that changes something must come from this site's own pages: the browser states
   * the page's origin, and another site cannot forge it.
   */
  async principal(req: FastifyRequest): Promise<Principal | null> {
    const token = readCookie(req, this.cookie);
    if (!token || !/^[\w-]{43}$/.test(token)) return null;
    if (req.method !== "GET" && req.method !== "HEAD" && req.headers.origin !== this.cfg.publicUrl) throw new Invalid("This request did not come from SystemCraft's own page.", 403);
    return this.accounts.principal(token);
  }

  routes(app: FastifyInstance, take: (key: string) => boolean): void {
    const page = (reply: FastifyReply, code: number, text: string) =>
      reply.code(code).type("text/html; charset=utf-8").send(`<!doctype html><meta charset="utf-8"><title>SystemCraft</title><p>${text}</p><p><a href="/">Back to SystemCraft</a></p>`);

    app.get("/auth/login", async (req, reply) => {
      if (!take(req.ip)) return page(reply, 429, "Too many sign-in attempts. Wait a minute and try again.");
      let config: oidc.Configuration;
      try { config = await this.discover(); } catch (e) { req.log.error(e); return page(reply, 502, "The sign-in service does not answer. Try again in a minute."); }
      const verifier = oidc.randomPKCECodeVerifier(), state = oidc.randomState(), nonce = oidc.randomNonce();
      const back = safeReturn((req.query as { return?: unknown }).return, this.cfg.publicUrl);
      this.setCookie(reply, "sc_login", Buffer.from(JSON.stringify({ verifier, state, nonce, back })).toString("base64url"), "/auth", 600);
      return reply.redirect(oidc.buildAuthorizationUrl(config, {
        redirect_uri: `${this.cfg.publicUrl}/auth/callback`, scope: "openid email profile", state, nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
      }).href);
    });

    app.get("/auth/callback", async (req, reply) => {
      if (!take(req.ip)) return page(reply, 429, "Too many sign-in attempts. Wait a minute and try again.");
      let login: { verifier: string; state: string; nonce: string; back: string };
      try { login = JSON.parse(Buffer.from(readCookie(req, "sc_login") ?? "", "base64url").toString()); } catch { return page(reply, 400, "This sign-in has expired. Start again."); }
      this.setCookie(reply, "sc_login", "", "/auth", 0);
      let claims: oidc.IDToken | undefined;
      try {
        // the address is built from our own setting: the Host header is the caller's to choose
        const tokens = await oidc.authorizationCodeGrant(await this.discover(), new URL(req.url, this.cfg.publicUrl), { pkceCodeVerifier: login.verifier, expectedState: login.state, expectedNonce: login.nonce, idTokenExpected: true });
        claims = tokens.claims();
      } catch (e) {
        // the error itself can hold the code or the provider's whole answer
        count("systemcraft_sign_ins_total", { outcome: "failed" }); req.log.warn(`sign-in failed: ${(e as Error).name} ${(e as { code?: string }).code ?? ""}`); return page(reply, 400, "Sign-in did not complete. Start again.");
      }
      const email = typeof claims?.email === "string" ? claims.email.toLowerCase() : "";
      if (!claims || !/^[^\s@<>"]+@[^\s@<>"]+$/.test(email)) return page(reply, 403, "Your account has no email address, which SystemCraft needs.");
      const emailVerified = claims.email_verified === true || this.cfg.trustEmail;
      if (this.cfg.allowedDomains.length && !(emailVerified && this.cfg.allowedDomains.includes(email.split("@")[1]))) {
        count("systemcraft_sign_ins_total", { outcome: "refused" }); await this.accounts.refused(email, networkOf(req.ip), "domain not allowed");
        return page(reply, 403, "Your email address is not one that may use this server.");
      }
      const name = (typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : email.split("@")[0]).slice(0, 100);
      let token: string;
      try { token = await this.accounts.signIn({ issuer: claims.iss, subject: claims.sub, email, emailVerified, name }, networkOf(req.ip)); }
      catch (e) { if (!(e instanceof Blocked)) throw e; count("systemcraft_sign_ins_total", { outcome: "refused" }); return page(reply, 403, "This account cannot use this server. Contact whoever runs it."); }
      count("systemcraft_sign_ins_total", { outcome: "ok" });
      this.setCookie(reply, this.cookie, token, "/", SESSION_DAYS * 86_400);
      return reply.redirect(safeReturn(login.back, this.cfg.publicUrl));
    });

    app.post("/auth/logout", async (req, reply) => {
      const p = await this.principal(req); // refuses another site's request
      if (p && (req.body as { everywhere?: unknown } | null)?.everywhere === true) await this.accounts.signOutEverywhere(p);
      const token = readCookie(req, this.cookie);
      if (token) await this.accounts.signOut(token);
      this.setCookie(reply, this.cookie, "", "/", 0);
      return { ok: true };
    });
  }
}
