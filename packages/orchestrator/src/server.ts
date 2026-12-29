// Fastify orchestrator: engine as an API, the AI routes, AI-run ledgers, traces and the static web app.
// Public-URL hardening: every body is validated before work starts (validate.ts), AI routes are rate-limited per client
// network and capped in concurrency, their engine work runs in worker threads within a limit of processor time (pool.ts),
// AI runs and traces are visible only to the session (or the team) that made them, errors never echo internals, and
// security headers are set on every response.
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import fastifyStatic from "@fastify/static";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve, join, isAbsolute } from "node:path";
import type { AiSpend, GoldenSelfCheck, HealthResponse, KeyTest, MeResponse } from "@systemcraft/shared";
import { runEngine, ENGINE_VERSION, modelVersion, sampleW1 } from "@systemcraft/engine";
import { CLOUDFLARE, config } from "./config";
import { createTraceStore, type TraceStore } from "./traces";
import { BadRequest, llmAvailable, noticeFor, type AiCtx } from "./ai-run";
import { checkGate } from "./grounding";
import { GROUNDING_FIXTURES } from "./fixtures";
import { ledgerAnswers, meterNow, spentByAll } from "./meter";
import { count, observe, renderMetrics } from "./metrics";
import { Jobs } from "./jobs";
import { keyGoesTo, tryKey } from "./llm";
import { MODELS } from "./models";
import { readAccess } from "./user-key";
import { Auth, type AuthConfig } from "./platform/auth";
import { databaseDown, purgeShared, type Db } from "./platform/db";
import { Accounts, allows, OrgStore, type Principal } from "./platform/store";
import { platformRoutes } from "./platform/routes";
import { gateExample } from "./gate-example";
import { InProgress, RateLimiter, networkOf } from "./limits";
import { Pool } from "./pool";
import { Stopped, TooMuchWork } from "./turn";
import type { WorkArgs, WorkName } from "./work";
import {
  Invalid, LIMITS, checkArchitecture, checkAssumptions, checkConstraints, checkLimit, checkOptions, checkRuleKeys, checkScenario, checkShape, checkText,
} from "./validate";

export { RateLimiter } from "./limits";

function session(req: FastifyRequest): string {
  const s = req.headers["x-session-id"];
  return typeof s === "string" && /^[A-Za-z0-9-]{8,64}$/.test(s) ? s : "anonymous";
}

/** The Golden sample self-check: W1 must give $322.15, 127.09 ms, FEASIBLE. */
export function goldenSelfCheck() {
  const r = runEngine(sampleW1());
  const ok = r.verdict === "FEASIBLE" && r.monthlyCost.value === 322.15 && r.latency.mean.value === 127.09;
  const g: GoldenSelfCheck = { ok, verdict: r.verdict, totalCost: r.monthlyCost.value, worstLatency: r.latency.mean.value, expected: { verdict: "FEASIBLE", totalCost: 322.15, worstLatency: 127.09 } };
  return g;
}

/** Content-Security-Policy for the built web app: its own files only; html-to-image's data:/blob: images. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "content-security-policy": CSP,
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};
/** once a browser has seen the site over HTTPS, it uses nothing else for a year */
const HSTS = "max-age=31536000";

export interface ServerOptions {
  /** Postgres, with its migrations applied. Without it, traces go to a file and there are no accounts. */
  db?: Db;
  /** sign-in settings (needs `db`); without them the server has no accounts */
  auth?: AuthConfig;
  /** sign-in requests a minute per client IP */
  signInRatePerMin?: number;
  traces?: TraceStore;
  /** false in most tests; the settings of the log otherwise */
  logger?: boolean | { level: string; stream: { write: (line: string) => void } };
  /** AI routes: requests a minute per client IP (default config.aiRatePerMin; 0 = no limit) */
  aiRatePerMin?: number;
  /** engine routes: requests a minute per client IP (default 600; 0 = no limit) */
  engineRatePerMin?: number;
  /** account routes: requests a minute of one person (default 300; 0 = no limit) */
  accountRatePerMin?: number;
  /** AI routes: requests in progress at once, for one person, and from one address (defaults in config.ts) */
  aiMaxConcurrent?: number;
  aiMaxPerPerson?: number;
  aiMaxPerAddress?: number;
  /** worker threads for engine work; 0 (the default, for tests) does it on this thread */
  threads?: number;
  /** processor time one request may use, and one address a minute, in seconds (defaults in config.ts) */
  workSeconds?: number;
  workSecondsPerMin?: number;
  /** overall LLM deadline per AI request in ms (default config.aiDeadlineMs) */
  aiDeadlineMs?: number;
}

const sameSecret = (a: string, b: string) => { const h = (x: string) => createHash("sha256").update(x).digest(); return timingSafeEqual(h(a), h(b)); };
const trustProxy = (v: string): boolean | string[] => (v === "true" ? true : v === "false" ? false : v.split(",").map((x) => x.trim()).flatMap((x) => (x === "cloudflare" ? CLOUDFLARE : [x])));

export async function buildServer(opts: ServerOptions = {}): Promise<FastifyInstance> {
  const logger = opts.logger ?? true;
  // who called is only in nginx's log, which is deleted after 14 days; what stands after "?" can be a sign-in code
  const quiet = { serializers: { req: (r: { method?: string; url?: string }) => ({ method: r.method, url: r.url?.split("?")[0] }) } };
  const app = Fastify({ logger: logger && { ...(logger === true ? {} : logger), ...quiet }, bodyLimit: 2 * 1024 * 1024, trustProxy: trustProxy(config.trustProxy) });
  const traces = opts.traces ?? (await createTraceStore((m) => app.log.info(m), opts.db ?? null));
  const limiter = new RateLimiter(opts.aiRatePerMin ?? config.aiRatePerMin);
  const inProgress = new InProgress({ server: opts.aiMaxConcurrent ?? config.aiMaxConcurrent, person: opts.aiMaxPerPerson ?? config.aiMaxPerPerson, address: opts.aiMaxPerAddress ?? config.aiMaxPerAddress });
  const workSeconds = opts.workSeconds ?? config.workSeconds, perMin = opts.workSecondsPerMin ?? config.workSecondsPerMin;
  const pool = new Pool({ threads: opts.threads ?? 0, limitMs: workSeconds * 1000, log: (m) => app.log.warn(m) });
  // four minutes' worth may be used at once: a hard question comes now and then, not all the time
  const workLimiter = new RateLimiter(perMin, undefined, Math.max(perMin * 4, workSeconds));
  const deadline = opts.aiDeadlineMs ?? config.aiDeadlineMs;
  const jobs = new Jobs(opts.db ?? null, (m) => app.log.warn(m));
  app.addHook("onClose", async () => { jobs.stopAll(); await pool.close(); });
  const accounts = opts.db && opts.auth ? new Accounts(opts.db) : null;
  const auth = accounts ? new Auth(opts.auth!, accounts) : null;
  const caller = async (req: FastifyRequest): Promise<Principal | null> => (auth ? auth.principal(req) : null);
  /** Whose AI runs and traces: the signed-in person, or the browser. A browser's id cannot contain a colon. */
  const owner = (req: FastifyRequest, p: Principal | null) => (p ? `user:${p.user.id}` : session(req));

  app.addHook("onSend", async (req, reply, payload) => {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!reply.hasHeader(k)) reply.header(k, v);
    if (req.protocol === "https") reply.header("strict-transport-security", HSTS);
    // answers hold people's designs and questions: no cache on the way may keep them
    if (/^\/(?:api|auth|healthz|metrics)\b/.test(req.url) && !reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
    return payload;
  });

  const tooMuch = `This needs more computing time than one request may use here (${workSeconds} seconds). Try a smaller design, or ask about one part of it.`;
  /** Engine work that can take seconds: in a worker thread, and counted for the address it came from. */
  const work = <N extends WorkName>(name: N, req: FastifyRequest, ctx: AiCtx, ...args: WorkArgs<N>) =>
    pool.run(name, ctx, args, (ms) => workLimiter.charge(networkOf(req.ip), ms / 1000)).catch((e) => { if (e instanceof TooMuchWork || e instanceof Stopped) count("systemcraft_work_ended_total", { reason: e instanceof Stopped ? "stopped" : "work" }); throw e; });
  /** Aborts when the person's connection closes before the answer is sent. */
  const left = (reply: FastifyReply): AbortSignal => {
    const c = new AbortController();
    reply.raw.once("close", () => { if (!reply.raw.writableFinished) c.abort(); });
    return c.signal;
  };

  // validation errors carry a safe message; anything unexpected is logged and answered without internals
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof Invalid) return reply.code(err.status).send({ error: err.message });
    if (err instanceof BadRequest) return reply.code(400).send({ error: err.message });
    if (err instanceof TooMuchWork) return reply.code(422).send({ error: tooMuch });
    if (err instanceof Stopped) return reply.code(499).send({ error: "Stopped." }); // nobody is there to read it
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      const msg = e.statusCode === 413 ? "The request is too large." : e.statusCode === 415 ? "Send JSON (content-type: application/json)." : e.code?.startsWith("FST_") ? e.message : "Bad request.";
      return reply.code(e.statusCode).send({ error: msg });
    }
    req.log.error(err);
    // sign-in, teams, spending and saved designs are in the database; the engine runs in the page and needs none of it
    if (databaseDown(err)) return reply.code(503).header("retry-after", "30").send({ error: "The database does not answer, so accounts, saved designs and the AI are not available for now. The design on your canvas still works: try again in a minute." });
    return reply.code(500).send({ error: "Internal error. The server log has the details." });
  });

  // the route pattern, not the URL, so ids and unknown paths cannot grow the list of counters
  app.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions.url ?? "unknown";
    count("systemcraft_http_requests_total", { status: `${Math.floor(reply.statusCode / 100)}xx`, route });
    observe("systemcraft_http_request_seconds", { route }, reply.elapsedTime / 1000);
  });

  /** Parse and check a JSON body before any work: an object, not too deep, not too many values. */
  const body = (req: FastifyRequest): Record<string, unknown> => {
    const b = req.body;
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Invalid("Send a JSON object.");
    checkShape(b);
    return b as Record<string, unknown>;
  };

  /** The key, model and limit a person sent. Their limit is counted for each browser, so a request must say which. */
  const accessOf = (req: FastifyRequest, p: Principal | null) => {
    if (p && !allows(p.org.role, "editor")) throw new Invalid(`Your role in ${p.org.name} is viewer, which cannot use the AI. Ask an owner to change it.`, 403);
    const access = readAccess(req.headers);
    if (access && owner(req, p) === "anonymous") throw new Invalid("x-session-id is required with an API key");
    return access;
  };
  const wait = (reply: FastifyReply, seconds: number, error: string) => reply.code(429).header("retry-after", String(seconds)).send({ error });
  const tooManyAi = (reply: FastifyReply) => wait(reply, 60, "Too many AI requests from this address. Wait a minute and try again.");
  const workedEnough = (reply: FastifyReply) => wait(reply, 60, "Requests from this address have used a lot of computing time. Wait a minute and try again.");
  const FULL = {
    person: "You already have several AI requests running. Wait until one of them has finished.",
    address: "Too many AI requests from this address are running. Try again in a few seconds.",
    server: "The server is busy with other AI requests. Try again in a few seconds.",
  };
  /** AI routes: who may call, a rate limit for each network, limits on requests in progress, and an overall LLM
   *  deadline. The caller must call `done` when the work has ended. */
  const enterAi = async (req: FastifyRequest, reply: FastifyReply, action: string): Promise<{ ctx: AiCtx; done: () => void } | null> => {
    const p = await caller(req);
    const access = accessOf(req, p);
    const address = networkOf(req.ip), who = owner(req, p);
    if (!limiter.take(address)) { tooManyAi(reply); return null; }
    if (!workLimiter.open(address)) { workedEnough(reply); return null; }
    const done = inProgress.enter(who === "anonymous" ? address : who, address);
    if (typeof done === "string") { wait(reply, 10, FULL[done]); return null; }
    try { if (p) await new OrgStore(opts.db!, p).record(`ai.${action}`); } catch (e) { done(); throw e; }
    return { ctx: { session: who, access, org: p?.org.id, traces, signal: AbortSignal.timeout(deadline) }, done };
  };
  /** An answer, with the reason when the model did not write all of it. */
  const explained = <T>(out: T, ctx: AiCtx): T => (ctx.notice ? { ...out, notice: ctx.notice } : out);
  const aiRoute = (action: string, fn: (req: FastifyRequest, ctx: AiCtx) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
    const a = await enterAi(req, reply, action);
    if (!a) return reply;
    try {
      a.ctx.stopped = left(reply);
      a.ctx.signal = AbortSignal.any([a.ctx.signal!, a.ctx.stopped]);
      const out = await fn(req, a.ctx);
      const label = (out as { label?: unknown } | null)?.label; // llm, template or baseline
      if (typeof label === "string") count("systemcraft_ai_answers_total", { feature: action, label });
      return explained(out, a.ctx);
    } finally { a.done(); }
  };

  const health = async (): Promise<HealthResponse> => ({ ok: true, version: config.version, engineVersion: ENGINE_VERSION, modelVersion: modelVersion(), llm: { mode: config.liveAi && (await ledgerAnswers()) ? "live" : "off", models: MODELS.map(({ id, name, inputUsdPerMTok, outputUsdPerMTok }) => ({ id, name, inputUsdPerMTok, outputUsdPerMTok })), keyGoesTo: keyGoesTo() }, traceStore: traces.kind, ...(config.siteNotice ? { notice: config.siteNotice } : {}), ...(config.reportUrl ? { reportUrl: config.reportUrl } : {}) });
  app.get("/api/health", async () => health());
  // worked out at most every few seconds, however often it is asked
  let checked: { at: number; golden: GoldenSelfCheck } | null = null;
  app.get("/healthz", async (_req, reply) => { if (!checked || performance.now() - checked.at > 5_000) checked = { at: performance.now(), golden: goldenSelfCheck() }; const g = checked.golden; return reply.code(g.ok ? 200 : 500).send({ ...(await health()), ok: g.ok, golden: g }); });

  // for this machine (the health check, a local Prometheus) or a holder of METRICS_TOKEN; nginx does not forward it
  app.get("/metrics", async (req, reply) => {
    const local = req.ip === "127.0.0.1" || req.ip === "::1" || req.ip === "::ffff:127.0.0.1";
    const byToken = config.metricsToken !== "" && sameSecret(req.headers.authorization ?? "", `Bearer ${config.metricsToken}`);
    if (!local && !byToken) return reply.code(404).send({ error: "Not found." });
    const spent = await spentByAll();
    return reply.type("text/plain; version=0.0.4").send(renderMetrics({ systemcraft_spend_ledger_up: spent === null ? 0 : 1, ...(spent === null ? {} : { systemcraft_spend_today_usd: spent }), systemcraft_ai_in_flight: inProgress.total }));
  });

  // the engine routes cost processor time, not money: a generous limit for each address
  const engineLimiter = new RateLimiter(opts.engineRatePerMin ?? 600);
  const SIZING_COST = 9; // on top of the one every request costs
  const tooMany = (reply: FastifyReply) => reply.code(429).header("retry-after", "10").send({ error: "Too many requests from this address. Wait a few seconds and try again." });
  /** a design with more parts than this is a large one: its engine run and its sizing each count for more */
  const LARGE_RUN = 60;
  const engineTurn = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!engineLimiter.take(networkOf(req.ip))) return tooMany(reply);
  };
  app.post("/api/engine/run", { preHandler: engineTurn }, async (req, reply) => {
    const architecture = checkArchitecture(body(req).architecture);
    // a large design does more work, so it counts for more
    if (architecture.nodes.length > LARGE_RUN && !engineLimiter.take(networkOf(req.ip), SIZING_COST)) return tooMany(reply);
    if (!workLimiter.open(networkOf(req.ip))) return workedEnough(reply);
    const r = await work("engine", req, { session: session(req), traces, stopped: left(reply) }, architecture);
    await traces.append({ kind: "engine", sessionId: session(req), runId: r.runId, summary: `engine ${r.runId}: ${r.verdict}, total ${r.monthlyCost.value}, worst ${r.latency.mean.value ?? r.latency.mean.state}` });
    return r;
  });

  app.post("/api/scenario", { preHandler: engineTurn }, async (req, reply) => {
    const b = body(req);
    const architecture = checkArchitecture(b.architecture);
    const scenario = checkScenario(b.scenario);
    // choosing sizes runs the engine many times over, so it counts for more than one plain run
    if (scenario.sizing !== "none" && !engineLimiter.take(networkOf(req.ip), SIZING_COST * (architecture.nodes.length > LARGE_RUN ? 5 : 1))) return tooMany(reply);
    if (!workLimiter.open(networkOf(req.ip))) return workedEnough(reply);
    return work("scenario", req, { session: session(req), traces, stopped: left(reply) }, architecture, scenario);
  });

  app.post("/api/ai/advisor", aiRoute("advisor", async (req, ctx) => {
    const b = body(req);
    const architecture = checkArchitecture(b.architecture);
    const question = checkText(b.question, "question", LIMITS.questionChars);
    return work("advisor", req, ctx, architecture, question);
  }));

  app.post("/api/ai/report", aiRoute("report", async (req, ctx) => {
    const b = body(req);
    return work("report", req, ctx, checkArchitecture(b.architecture), checkOptions(b.options));
  }));

  const architectWork = (req: FastifyRequest) => {
    const b = body(req);
    const architecture = checkArchitecture(b.architecture), constraints = checkConstraints(b.constraints), assumptions = checkAssumptions(b.assumptions);
    const requirement = b.requirement === undefined || b.requirement === null ? undefined : checkText(b.requirement, "requirement", LIMITS.requirementChars, false);
    const skipRules = checkRuleKeys(b.skipRules);
    return (ctx: AiCtx) => work("architect", req, ctx, architecture, { constraints: constraints as never, assumptions, requirement, skipRules });
  };
  const architectRoute = aiRoute("architect", async (req, ctx) => architectWork(req)(ctx));
  // the same work in the background: it can take minutes, which is too long to hold one request open
  app.post("/api/ai/jobs/architect", async (req, reply) => {
    const start = architectWork(req); // a bad request is refused now, not reported by the job
    if (session(req) === "anonymous" && !(await caller(req))) throw new Invalid("x-session-id is required for a background job");
    const a = await enterAi(req, reply, "architect");
    if (!a) return reply;
    const job = await jobs.start(a.ctx.session, async (stop, progress) => {
      const ctx: AiCtx = { ...a.ctx, progress, stopped: stop, signal: AbortSignal.any([a.ctx.signal!, stop]) };
      try { return explained(await start(ctx), ctx); } finally { a.done(); }
    }, (e) => { if (e instanceof Invalid || e instanceof BadRequest) return e.message; if (e instanceof TooMuchWork) return tooMuch; if (e instanceof Stopped) { app.log.info("an Architect job was stopped by the person who started it"); return e.message; } app.log.error(e); return "The Architect stopped because of an internal error. The server log has the details."; });
    return reply.code(202).send(job);
  });
  const jobRoute = (act: "get" | "cancel") => async (req: FastifyRequest) => {
    const job = await jobs[act]((req.params as { id: string }).id, owner(req, await caller(req)));
    if (!job) throw new Invalid("That job is no longer here. The server may have restarted: run it again.", 404);
    return job;
  };
  app.get("/api/ai/jobs/:id", jobRoute("get"));
  app.delete("/api/ai/jobs/:id", jobRoute("cancel"));
  app.post("/api/ai/architect", architectRoute);

  // does this key work with this model? No text is written, so it costs nothing
  app.post("/api/ai/key", async (req, reply): Promise<KeyTest | FastifyReply> => {
    const p = await caller(req);
    const ctx: AiCtx = { session: owner(req, p), access: accessOf(req, p), traces };
    if (!limiter.take(networkOf(req.ip))) return tooManyAi(reply);
    if (!(await llmAvailable(ctx)).ok && ctx.notice!.code !== "limit") return { ok: false, notice: ctx.notice! };
    try { await tryKey(ctx.access!); return { ok: true }; } catch (e) { return { ok: false, notice: noticeFor(e) }; }
  });

  app.post("/api/ai/constraints", aiRoute("constraints", async (req, ctx) => {
    const b = body(req);
    return work("constraints", req, ctx, checkArchitecture(b.architecture), checkText(b.requirement, "requirement", LIMITS.requirementChars, false));
  }));

  app.post("/api/ai/draft", aiRoute("draft", async (req, ctx) => {
    const b = body(req);
    const text = checkText(b.requirement ?? b.prompt, "requirement", LIMITS.requirementChars);
    return work("draft", req, ctx, text);
  }));

  // an AI run's ledger is visible to whoever made it and, when they were signed in, to their team
  app.get("/api/ai-runs/:id", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!/^air_[0-9a-f]{16}$/.test(id)) return reply.code(400).send({ error: "bad id" });
    const p = await caller(req), me = owner(req, p);
    const rows = me === "anonymous" ? [] : (await traces.byAiRun(id)).filter((r) => r.sessionId === me || (p !== null && r.orgId === p.org.id));
    if (!rows.length) return reply.code(404).send({ error: "not found" });
    const steps = rows.map((r) => { const p = r.payload as { seq: number; kind: string; data: unknown }; return { seq: p.seq, kind: p.kind, at: r.at, data: p.data }; }).sort((a, b) => a.seq - b.seq);
    return { id, kind: rows[0].kind.replace(/^ai\./, ""), steps };
  });

  // always the same answer, so it is worked out once
  let fixtures: unknown[] | null = null;
  app.get("/api/grounding/fixtures", async () => {
    const { gate, arch } = gateExample();
    return (fixtures ??= GROUNDING_FIXTURES.map((f) => ({ ...f, expectOk: f.expected === "pass", why: f.rule ?? "", result: checkGate(f.prose, gate, arch) })));
  });
  app.post("/api/grounding/check", { preHandler: engineTurn }, async (req, reply) => {
    const b = body(req);
    if (typeof b.prose !== "string") throw new Invalid("prose is required");
    if (b.prose.length > LIMITS.proseChars) throw new Invalid(`prose can be at most ${LIMITS.proseChars} characters`, 413);
    if (!workLimiter.open(networkOf(req.ip))) return workedEnough(reply);
    const r = await work("grounding", req, { session: session(req), traces, stopped: left(reply) }, b.prose);
    await traces.append({ kind: "grounding", sessionId: session(req), summary: `gate ${r.ok ? "passed" : `blocked ${r.violations.length} item(s)`}` });
    return r;
  });

  // what the caller's own AI requests have cost today
  app.get("/api/meter", async (req): Promise<AiSpend> => meterNow(owner(req, await caller(req))));
  // the caller's own recent rows, without payloads or session ids
  app.get("/api/traces", async (req) => {
    const me = owner(req, await caller(req));
    const limit = checkLimit((req.query as { limit?: unknown }).limit);
    return { rows: me === "anonymous" ? [] : await traces.recent(limit, me) };
  });

  if (auth && accounts) {
    const signIns = new RateLimiter(opts.signInRatePerMin ?? 60); // a sign-in is two requests, and an office can share one address
    auth.routes(app, (ip) => signIns.take(networkOf(ip)));
    platformRoutes(app, auth, accounts, opts.db!, opts.accountRatePerMin);
    app.addHook("onReady", async () => {
      accounts.revalue().then((n) => { if (n) app.log.info(`${n} saved design(s) calculated again with the current prices and formulas`); }, (e: Error) => app.log.error(e, "could not calculate saved designs again"));
    });
  } else app.get("/api/me", async (): Promise<MeResponse> => ({ accounts: false }));

  // AI questions and answers are kept for a stated number of days, with or without a database
  const purge = () => Promise.all([traces.purge?.(config.aiHistoryDays), accounts?.purge(), opts.db && purgeShared(opts.db)]).catch((e: Error) => app.log.error(e, "nightly clean-up failed"));
  const nightly = setInterval(purge, 24 * 3600_000).unref();
  app.addHook("onReady", async () => { void purge(); });
  app.addHook("onClose", async () => clearInterval(nightly));

  // STATIC_DIR may be relative (to the working directory); @fastify/static needs an absolute root
  const fromEnv = config.staticDir ? (isAbsolute(config.staticDir) ? config.staticDir : resolve(process.cwd(), config.staticDir)) : "";
  const candidates = [fromEnv, resolve(process.cwd(), "apps/web/dist"), resolve(process.cwd(), "public")].filter(Boolean);
  const staticDir = candidates.find((d) => existsSync(join(d, "index.html")));
  if (staticDir) {
    await app.register(fastifyStatic, { root: staticDir, prefix: "/" });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "not found" });
      return reply.sendFile("index.html");
    });
    app.log.info(`serving web app from ${staticDir}`);
  }
  return app;
}
