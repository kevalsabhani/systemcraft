// The real LLM client against a fake Anthropic endpoint: spend is recorded when a call fails, concurrent calls cannot
// all pass the daily limit, the server caps AI requests in progress, and the request deadline stops a slow provider.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sampleW1 } from "@systemcraft/engine";

let fake: Server;
let calls = 0;
let delayMs = 0;
const reply = { stop_reason: "max_tokens", input_tokens: 50_000, output_tokens: 8_000 };

beforeAll(async () => {
  fake = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      calls++;
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: `msg_${calls}`, type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "{\"markdown\": \"unfinished" }], stop_reason: reply.stop_reason, stop_sequence: null, usage: { input_tokens: reply.input_tokens, output_tokens: reply.output_tokens } }));
      }, delayMs);
    });
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", () => r()));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
afterAll(async () => {
  fake.closeAllConnections();
  await new Promise((r) => fake.close(r));
  delete process.env.ANTHROPIC_BASE_URL;
});
beforeEach(async () => { calls = 0; delayMs = 0; (await import("../src/meter")).resetMeter(); });

const traces = () => ({ kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } });
const ask = (app: { inject: (o: object) => Promise<{ statusCode: number; json: () => { label?: string } }> }, sid: string, dailyUsd = "5") =>
  app.inject({ method: "POST", url: "/api/ai/advisor", payload: { architecture: sampleW1(), question: "Should we move the database to NoSQL for a 3× surge?" }, headers: { "x-session-id": sid, "x-ai-key": "sk-ant-api03-not-real", "x-ai-daily-usd": dailyUsd } });

describe("LLM spend with a fake provider", () => {
  it("records the tokens of a call that fails (max_tokens) and still answers from the template", async () => {
    const { buildServer } = await import("../src/server");
    const app = await buildServer({ traces: traces(), logger: false, aiRatePerMin: 0 });
    const r = await ask(app, "spend-session-01");
    expect(r.statusCode).toBe(200);
    expect(r.json().label).toBe("template");
    expect(calls).toBe(1);
    const m = (await app.inject({ url: "/api/meter", headers: { "x-session-id": "spend-session-01" } })).json() as { today: { inputTokens: number; outputTokens: number; usd: number } };
    expect(m.today).toEqual({ inputTokens: 50_000, outputTokens: 8_000, usd: 0.18 }); // $2 and $10 a million
    await app.close();
  });

  it("concurrent requests of one person cannot all pass the check of their limit (reservations)", async () => {
    delayMs = 300;
    const { buildServer } = await import("../src/server");
    const app = await buildServer({ traces: traces(), logger: false, aiRatePerMin: 0, aiMaxPerPerson: 8 });
    const rs = await Promise.all(Array.from({ length: 8 }, () => ask(app, "spend-session-02", "0.4")));
    expect(rs.every((r) => r.statusCode === 200)).toBe(true);
    // the estimate of a call is 20,000 tokens in and 8,000 out, $0.12: a $0.40 limit admits three at once, not eight
    expect(calls).toBeLessThanOrEqual(3);
    const before = calls;
    await ask(app, "spend-session-02", "0.4"); // the limit is now used up: no provider call
    expect(calls).toBe(before);
    await app.close();
  }, 180_000);

  it("caps AI requests in progress across the server with a JSON 429", async () => {
    delayMs = 300;
    const { buildServer } = await import("../src/server");
    const app = await buildServer({ traces: traces(), logger: false, aiRatePerMin: 0, aiMaxConcurrent: 2 });
    const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => ask(app, `conc-session-0${i}`)));
    const codes = rs.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 200).length).toBe(2);
    expect(codes.filter((c) => c === 429).length).toBe(3);
    expect((rs.find((r) => r.statusCode === 429)!.json() as { error: string }).error).toMatch(/busy/);
    await app.close();
  });

  it("the request deadline stops a slow provider and falls back to the template", async () => {
    delayMs = 20_000; // far beyond the 6 s limit below, so only the 300 ms deadline can make it pass
    const { buildServer } = await import("../src/server");
    const app = await buildServer({ traces: traces(), logger: false, aiRatePerMin: 0, aiDeadlineMs: 300 });
    const t = Date.now();
    const r = await ask(app, "slow-session-001");
    // generous for a loaded machine; without the deadline this would wait out the provider's full timeout
    expect(Date.now() - t).toBeLessThan(6_000);
    expect(r.json().label).toBe("template");
    await app.close();
  });
});

describe("describeLlmError", () => {
  it("passes on the provider's reason for a 400, such as a low credit balance", async () => {
    const { describeLlmError } = await import("../src/llm");
    const Anthropic = (await import("@anthropic-ai/sdk")).default;
    const e = new Anthropic.BadRequestError(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, undefined, new Headers());
    expect(describeLlmError(e)).toBe("LLM error 400: Your credit balance is too low to access the Anthropic API.");
  });
});
