// Behind an Anthropic-compatible gateway (for example a LiteLLM proxy): requests go to ANTHROPIC_BASE_URL with the
// gateway's model alias, and with LLM_FALLBACKS=off the body carries no `fallbacks` field (LiteLLM reads that name as
// its own router setting).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

let gw: Server;
const seen: { url: string; auth: string; body: Record<string, unknown> }[] = [];
/** when true the fake model keeps asking for a tool until the request allows none */
let toolHappy = false;
const text = (t: string) => ({ id: "msg_t", type: "message", role: "assistant", model: "sonnet-prod", content: [{ type: "text", text: t }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 3 } });
const toolUse = (n: number) => ({ id: `msg_${n}`, type: "message", role: "assistant", model: "sonnet-prod", content: [{ type: "tool_use", id: `tu_${n}`, name: "lookup", input: { id: "f1" } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 5, output_tokens: 3 } });

beforeAll(async () => {
  gw = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      // the SDK sends the key as x-api-key or as a Bearer token; LiteLLM accepts either
      seen.push({ url: req.url ?? "", auth: String(req.headers["x-api-key"] ?? req.headers["authorization"] ?? ""), body: JSON.parse(body) });
      res.writeHead(200, { "content-type": "application/json" });
      const b = seen[seen.length - 1].body as { tool_choice?: { type: string } };
      res.end(JSON.stringify(toolHappy && b.tool_choice?.type !== "none" ? toolUse(seen.length) : text("{\"answer\":\"hi\"}")));
    });
  });
  await new Promise<void>((r) => gw.listen(0, "127.0.0.1", () => r()));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(gw.address() as AddressInfo).port}`;
  process.env.LLM_MODEL = "sonnet-prod";
  process.env.LLM_FALLBACKS = "off";
});
afterAll(async () => {
  gw.closeAllConnections();
  await new Promise((r) => gw.close(r));
  for (const k of ["ANTHROPIC_BASE_URL", "LLM_MODEL", "LLM_FALLBACKS"]) delete process.env[k];
});

const KEY = "gateway-token-0123";
const access = async () => (await import("../src/user-key")).readAccess({ "x-ai-key": KEY })!;

describe("LLM through a gateway", () => {
  it("calls the gateway's /v1/messages with its model alias and no fallbacks field", async () => {
    const { config } = await import("../src/config");
    expect(config.baseUrl).toBe(process.env.ANTHROPIC_BASE_URL);
    const { callStructured } = await import("../src/llm");
    const r = await callStructured<{ answer: string }>({ access: await access(), system: "s", messages: [{ role: "user", content: "hello" }], schema: { type: "object" }, effort: "low" });
    expect(r.value.answer).toBe("hi");
    expect(seen).toHaveLength(1);
    expect(seen[0].url.startsWith("/v1/messages")).toBe(true);
    expect(seen[0].auth).toMatch(new RegExp(`^(Bearer )?${KEY}$`));
    expect(seen[0].body.model).toBe("sonnet-prod");
    expect("fallbacks" in seen[0].body).toBe(false);
  });

  it("marks the system prompt and only the newest message for prompt caching", async () => {
    seen.length = 0;
    toolHappy = true;
    const { callStructured } = await import("../src/llm");
    const tool = { name: "lookup", description: "d", input_schema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } }, run: () => ({ ok: true }) };
    await callStructured<{ answer: string }>({ access: await access(), system: "s", messages: [{ role: "user", content: "hello" }], schema: { type: "object" }, effort: "low", tools: [tool], maxToolRounds: 3 });
    for (const req of seen) {
      const body = JSON.stringify(req.body);
      const marks = body.split('"cache_control"').length - 1;
      expect(marks).toBe(2); // system + newest message, never more as the conversation grows
      const sys = req.body.system as { cache_control?: unknown }[];
      expect(sys[0].cache_control).toEqual({ type: "ephemeral" });
      const msgs = req.body.messages as { content: { cache_control?: unknown }[] }[];
      const lastBlocks = msgs[msgs.length - 1].content;
      expect(lastBlocks[lastBlocks.length - 1].cache_control).toEqual({ type: "ephemeral" });
    }
  });

  it("allows no tool call on the last round, so a tool-happy model still answers", async () => {
    seen.length = 0;
    toolHappy = true;
    const { callStructured } = await import("../src/llm");
    const tool = { name: "lookup", description: "d", input_schema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } }, run: () => ({ ok: true }) };
    const r = await callStructured<{ answer: string }>({ access: await access(), system: "s", messages: [{ role: "user", content: "hello" }], schema: { type: "object" }, effort: "low", tools: [tool], maxToolRounds: 3 });
    expect(r.value.answer).toBe("hi");
    expect(seen).toHaveLength(4);
    expect(seen.slice(0, 3).map((x) => (x.body.tool_choice as { type: string }).type)).toEqual(["auto", "auto", "auto"]);
    expect((seen[3].body.tool_choice as { type: string }).type).toBe("none");
    toolHappy = false;
  });

  it("counts cached input at its price in the usage the meter sees", async () => {
    const { withCacheBreakpoint } = await import("../src/llm");
    const out = withCacheBreakpoint([{ role: "user", content: "a" }]);
    expect(out[0].content).toEqual([{ type: "text", text: "a", cache_control: { type: "ephemeral" } }]);
  });

  it("shows the Advisor how sure the base verdict is, as citable confidence rows", async () => {
    seen.length = 0;
    toolHappy = false;
    const { buildServer } = await import("../src/server");
    const { sampleW1 } = await import("@systemcraft/engine");
    const app = await buildServer({ traces: { kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } }, logger: false, aiRatePerMin: 0 } as never);
    await app.inject({ method: "POST", url: "/api/ai/advisor", payload: { architecture: sampleW1(), question: "Is this design safe?" }, headers: { "x-session-id": "conf-session-01", "x-ai-key": KEY } });
    await app.close();
    const first = seen[0].body as { messages: { content: unknown }[]; system: { text: string }[] };
    const table = JSON.stringify(first.messages[0].content);
    expect(table).toMatch(/f\d+ \| confidence\.pass_pct \| /);
    expect(table).toMatch(/confidence\.at_risk_util/);
    expect(first.system[0].text).toMatch(/confidence rows/);
  });
});
