// Bring Your Own Key: each AI request uses the key it came with and no other. The key never reaches an answer, a trace,
// a log, a metric or the spend ledger. The provider here is a small server on this machine; no credits are spent.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import type { FastifyInstance } from "fastify";
import { sampleW1 } from "@systemcraft/engine";

const ANN = "sk-ant-api03-ann-0123456789abcdef", BOB = "gateway.token-of-bob-0123456789", SERVER = "sk-ant-api03-server-key-000000";
type Seen = { method: string; url: string; key: string; body: { model?: string; messages?: unknown[] } };
const seen: Seen[] = [];
let provider: Server;
/** what the provider answers; the default is an answer without figures */
let answer: (s: Seen) => { status: number; body: unknown; waitMs?: number };
const message = (text: string, stop = "end_turn") => ({ id: "msg_1", type: "message", role: "assistant", model: "m", content: [{ type: "text", text }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1_000, output_tokens: 200 } });
const good = () => ({ status: 200, body: message(JSON.stringify({ markdown: "It is {{verdict:base}}.", options: null, recommended: null })) });
/** KEY in the text stands for the key the provider was sent, which some repeat in their errors */
const refuse = (status: number, type: string, text: string) => (s: Seen) => ({ status, body: { type: "error", error: { type, message: text.replace(/KEY/g, s.key) } } });

const rows: unknown[] = [];
const traces = { kind: "memory" as const, async append(r: unknown) { rows.push(r); }, async recent() { return []; }, async byAiRun() { return []; } };
let app: FastifyInstance, config: typeof import("../src/config").config, meter: typeof import("../src/meter");
const said: string[] = [];
const ledger = join(mkdtempSync(join(tmpdir(), "sc-keys-")), "spend.jsonl");

beforeAll(async () => {
  provider = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      // the client library may send a key in either header; both together would show here
      const key = [req.headers["x-api-key"], req.headers.authorization?.replace(/^Bearer /, "")].filter(Boolean).join(" and ");
      const s: Seen = { method: req.method!, url: req.url!, key, body: raw ? JSON.parse(raw) : {} };
      seen.push(s);
      const a = answer(s);
      setTimeout(() => { res.writeHead(a.status, { "content-type": "application/json" }); res.end(JSON.stringify(a.body)); }, a.waitMs ?? 0);
    });
  });
  await new Promise<void>((r) => provider.listen(0, "127.0.0.1", () => r()));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  // a key and a token on the server must never be used
  process.env.ANTHROPIC_API_KEY = SERVER; process.env.ANTHROPIC_AUTH_TOKEN = SERVER;
  ({ config } = await import("../src/config"));
  meter = await import("../src/meter");
  const { buildServer } = await import("../src/server");
  app = await buildServer({ traces: traces as never, logger: { level: "trace", stream: { write: (l: string) => { said.push(l); } } }, aiRatePerMin: 0 });
});
afterAll(async () => {
  await app.close(); provider.closeAllConnections(); await new Promise((r) => provider.close(r));
  for (const k of ["ANTHROPIC_BASE_URL", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) delete process.env[k];
});
beforeEach(() => { seen.length = 0; rows.length = 0; said.length = 0; answer = good; config.liveAi = true; meter.resetMeter(); });

const headers = (key?: string, extra: Record<string, string> = {}) => ({ "x-session-id": "browser-of-ann", ...(key ? { "x-ai-key": key } : {}), ...extra });
const post = async (url: string, payload: object, h: Record<string, string>) => { const r = await app.inject({ method: "POST", url, payload, headers: h }); return { status: r.statusCode, body: r.json(), text: r.body }; };
const ask = (h: Record<string, string>, question = "Is this design safe?") => post("/api/ai/advisor", { architecture: sampleW1(), question }, h);

describe("whose key is used", () => {
  it("without a key, code answers and the provider is never called, even with a key on the server", async () => {
    const r = await ask(headers());
    expect(r).toMatchObject({ status: 200, body: { label: "template", notice: { code: "no_key" } } });
    for (const [url, body] of [["architect", { architecture: sampleW1() }], ["constraints", { architecture: sampleW1(), requirement: "Keep the database." }], ["draft", { requirement: "A shop with 200 requests a second" }]] as const)
      expect((await post(`/api/ai/${url}`, body, headers())).body.notice, url).toMatchObject({ code: "no_key" });
    expect(seen).toEqual([]);
  });
  it("sends the person's own key, with the model they chose, and nothing of the server's", async () => {
    const r = await ask(headers(ANN, { "x-ai-model": "claude-opus-5-6" }));
    expect(r.body).toMatchObject({ label: "llm" }); expect(r.body.notice).toBeUndefined();
    expect(seen).toHaveLength(1); expect(seen[0]).toMatchObject({ key: ANN, body: { model: "claude-opus-5-6" } });
    await ask(headers(BOB));
    expect(seen[1]).toMatchObject({ key: BOB, body: { model: "claude-sonnet-5-6" } });
  });
  it("two people asking at the same moment never use each other's key", async () => {
    answer = () => ({ ...good(), waitMs: Math.random() * 30 });
    await Promise.all(Array.from({ length: 10 }, (_, i) => { const who = i % 2 ? "ann" : "bob"; return ask({ "x-session-id": `browser-${who}-${i}`, "x-ai-key": who === "ann" ? ANN : BOB }, `Question of ${who}: is it safe?`); }));
    expect(seen).toHaveLength(10);
    for (const s of seen) expect(JSON.stringify(s.body.messages)).toContain(s.key === ANN ? "Question of ann" : "Question of bob");
  });
  it("refuses a model that is not on the list, a key that cannot be one, and a limit that is not an amount", async () => {
    expect(await ask(headers(ANN, { "x-ai-model": "claude-fable-5-2" }))).toMatchObject({ status: 400, body: { error: expect.stringContaining("model") } });
    for (const bad of ["short", "has a space in the middle", `${ANN}"}`]) {
      const r = await ask(headers(bad)); expect(r.status, bad).toBe(400); expect(r.text).not.toContain(bad);
    }
    for (const bad of ["-1", "many", "Infinity"]) expect((await ask(headers(ANN, { "x-ai-daily-usd": bad }))).status, bad).toBe(400);
    // the limit is counted for each browser, so a request must say which one it is
    expect((await ask({ "x-ai-key": ANN })).status).toBe(400);
    expect(seen).toEqual([]);
  });
});

describe("the key stays out of everything the server keeps or says", () => {
  const everywhere = async (...answers: string[]) => [...answers, JSON.stringify(rows), said.join(""), (await app.inject({ url: "/metrics" })).body, readFileSync(ledger, "utf8")].join("\n");
  it.each([
    ["a good answer", good],
    ["a refused key repeated in the error", refuse(401, "authentication_error", "invalid x-api-key: KEY")],
    ["a gateway that repeats the key in a bad request", refuse(400, "invalid_request_error", `${"x".repeat(180)} KEY is over budget`)],
    ["a provider that fails", refuse(500, "api_error", "failed for KEY")],
    ["an answer that is not JSON", (s: Seen) => ({ status: 200, body: message(`my key is ${s.key}`) })],
  ])("%s", async (_name, reply) => {
    answer = reply; meter.openLedger(ledger, () => {});
    const out: string[] = [];
    for (const key of [ANN, BOB]) {
      out.push((await ask(headers(key), `Why is my key ${key} refused?`)).text);
      const job = (await post("/api/ai/jobs/architect", { architecture: sampleW1() }, headers(key))).body as { id: string; status: string };
      for (let i = 0; i < 400; i++) { const j = await app.inject({ url: `/api/ai/jobs/${job.id}`, headers: headers() }); if (j.json().status !== "running") { out.push(j.body); break; } await new Promise((r) => setTimeout(r, 10)); }
      out.push((await app.inject({ url: `/api/ai/key`, method: "POST", headers: headers(key) })).body);
    }
    expect(out).toHaveLength(6); expect(seen.length).toBeGreaterThan(3); expect(rows.length).toBeGreaterThan(3);
    const all = await everywhere(...out);
    // no part of a key either: a message cut to length must not keep its first half
    for (const part of [ANN, BOB, ANN.slice(0, 20), BOB.slice(0, 20), SERVER]) expect(all.includes(part) && all.slice(all.indexOf(part) - 300, all.indexOf(part) + 60), part).toBe(false);
  }, 60_000);
  it("cannot be printed by accident", async () => {
    const { readAccess } = await import("../src/user-key");
    const a = readAccess({ "x-ai-key": ANN })!;
    for (const text of [JSON.stringify(a), String(a.key), inspect(a, { depth: 9, showHidden: true }), `${a.key}`]) expect(text).not.toContain("ann-0123");
  });
});

describe("what a person is told", () => {
  it.each([
    [401, "authentication_error", "invalid x-api-key", "key_refused"], [403, "permission_error", "not allowed", "key_refused"],
    [402, "billing_error", "pay first", "no_credit"], [400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API.", "no_credit"],
    [404, "not_found_error", "model: claude-sonnet-5-6", "model"], [429, "rate_limit_error", "slow down", "rate_limit"], [400, "invalid_request_error", "something else", "failed"],
  ])("%i %s: a plain reason beside an answer from code", async (status, type, text, code) => {
    // 429 is tried again by the client, at once here
    answer = () => ({ status, body: { type: "error", error: { type, message: text } } });
    const r = await ask(headers(ANN));
    expect(r).toMatchObject({ status: 200, body: { label: "template", notice: { code } } });
    expect(r.body.notice.message).toMatch(/^[A-Z].*\.$/);
    // the person's own account is not a fault of this server, so it must not raise the operator's alert
    const m = (await app.inject({ url: "/metrics" })).body;
    if (code !== "failed") expect(m).toContain('systemcraft_llm_calls_total{outcome="refused"}');
  }, 30_000);
  it("the daily limit is the person's own, for each browser, and stops the call before it is made", async () => {
    const small = { "x-ai-daily-usd": "0.2" };
    expect((await ask(headers(ANN, small))).body.label).toBe("llm");
    const used = (await app.inject({ url: "/api/meter", headers: headers() })).json();
    expect(used).toMatchObject({ today: { inputTokens: 1_000, outputTokens: 200, usd: 0.004 } }); // $2 and $10 a million
    const other = meter.reserve({ who: "browser-of-ann", dailyUsd: 1 }, 0.1); // another tab has spent more
    if (other.ok) meter.settle(other.id, { inputTokens: 0, outputTokens: 0, usd: 0.15 });
    const calls = seen.length, r = await ask(headers(ANN, small));
    expect(r.body).toMatchObject({ label: "template", notice: { code: "limit", message: expect.stringContaining("$0.20") } }); expect(seen).toHaveLength(calls);
    expect((await ask(headers(ANN, { "x-ai-daily-usd": "1" }))).body.label).toBe("llm");
    expect((await ask({ ...headers(BOB, small), "x-session-id": "browser-of-bob" })).body.label).toBe("llm");
  });
  it("live AI can be switched off for everyone; answers from code go on", async () => {
    config.liveAi = false;
    expect((await ask(headers(ANN))).body).toMatchObject({ label: "template", notice: { code: "paused" } });
    expect((await post("/api/ai/key", {}, headers(ANN))).body).toMatchObject({ ok: false, notice: { code: "paused" } });
    expect((await app.inject({ url: "/api/health" })).json().llm.mode).toBe("off");
    expect(seen).toEqual([]);
  });
  it("the page learns which models there are, what they cost and where the key goes", async () => {
    const { llm } = (await app.inject({ url: "/api/health" })).json();
    expect(llm).toMatchObject({ mode: "live", keyGoesTo: `127.0.0.1:${(provider.address() as AddressInfo).port}` });
    expect(llm.models.map((m: { id: string }) => m.id)).toEqual(["claude-sonnet-5-6", "claude-opus-5-6"]);
    expect(llm.models[0]).toMatchObject({ name: "Claude Sonnet 5.6", inputUsdPerMTok: 2, outputUsdPerMTok: 10 });
  });
});

describe("testing a key", () => {
  it("asks for the model's description, which writes nothing and costs nothing", async () => {
    answer = () => ({ status: 200, body: { type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-11-01T00:00:00Z" } });
    expect((await post("/api/ai/key", {}, headers(ANN, { "x-ai-model": "claude-opus-5-6" }))).body).toEqual({ ok: true });
    expect(seen).toHaveLength(1); expect(seen[0]).toMatchObject({ method: "GET", key: ANN }); expect(seen[0].url).toMatch(/^\/v1\/models\/claude-opus-5-6/);
  });
  it("says why a key does not work", async () => {
    expect((await post("/api/ai/key", {}, headers())).body).toMatchObject({ ok: false, notice: { code: "no_key" } });
    answer = refuse(401, "authentication_error", "invalid x-api-key");
    expect((await post("/api/ai/key", {}, headers(ANN))).body).toMatchObject({ ok: false, notice: { code: "key_refused" } });
  });
});

it("a reply cut off because it broke its schema is thrown away and asked for once more", async () => {
  answer = () => (seen.length === 1 ? { status: 200, body: message("{\"markdown\": \"It is", "schema_enforcement_failed") } : good());
  expect((await ask(headers(ANN))).body.label).toBe("llm");
  expect(seen).toHaveLength(2); expect(seen[1].body.messages).toHaveLength(1);
  answer = () => ({ status: 200, body: message("{", "schema_enforcement_failed") }); seen.length = 0;
  expect((await ask(headers(ANN))).body).toMatchObject({ label: "template", notice: { code: "failed" } }); expect(seen).toHaveLength(2);
});
