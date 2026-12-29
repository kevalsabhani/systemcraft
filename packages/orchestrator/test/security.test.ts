// Public-URL hardening: request validation, limits, session scoping, the gate's linear scan and its bypasses,
// the bounded trace store and the security headers.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync, existsSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { FastifyInstance } from "fastify";
import { sampleW1 } from "@systemcraft/engine";
import { buildServer, RateLimiter } from "../src/server";
import { checkGate } from "../src/grounding";
import { gateExample } from "../src/gate-example";
import { capRow, createFileStore, MAX_ROW_BYTES } from "../src/traces";

const memTraces = () => {
  const rows: { kind: string; summary: string; sessionId?: string; payload?: unknown; at: string; id: string }[] = [];
  return {
    rows,
    kind: "memory" as const,
    async append(r: { kind: string; summary: string; sessionId?: string; payload?: unknown }) { rows.push({ id: String(rows.length), at: new Date().toISOString(), ...capRow(r) }); },
    async recent(limit: number, sessionId?: string) { return rows.filter((r) => sessionId === undefined || r.sessionId === sessionId).slice(-limit).reverse().map(({ payload: _p, sessionId: _s, ...r }) => r); },
    async byAiRun(id: string) { return rows.filter((r) => (r.payload as { aiRunId?: string })?.aiRunId === id); },
  };
};

/** Processor time since t, in ms: a busy machine does not add to it, as it does to the clock. */
const cpuMs = (t: NodeJS.CpuUsage) => { const u = process.cpuUsage(t); return (u.user + u.system) / 1000; };

describe("grounding gate: linear scan and bypasses", () => {
  const { gate, arch } = gateExample();
  // limits are generous so they hold on a loaded machine; they still catch a quadratic blow-up (seconds, not ms)
  it("a 200,000-character reply with no spaces is rejected at once (GG8 runs first)", () => {
    const t = process.cpuUsage();
    const r = checkGate("a".repeat(200_000), gate, arch);
    expect(cpuMs(t)).toBeLessThan(1000);
    expect(r.violations.map((v) => v.rule)).toEqual(["GG8"]);
  });
  it("the numeral scan stays linear at the 4,000-character limit", () => {
    const t = process.cpuUsage();
    for (let i = 0; i < 20; i++) checkGate("a".repeat(3999), gate, arch);
    expect(cpuMs(t)).toBeLessThan(1500);
  });
  const blocked: [string, string][] = [
    ["It costs db.4200 a month.", "GG3"],
    ["Expect USD-322-t3.x for this.", "GG3"],
    ["Ⅷ dollars a month.", "GG3"],
    ["About seventy-five dollars.", "NW"],
    ["Roughly eighty per cent busy.", "NW"],
    ["Cheaper by a factor of nine to ten.", "NW"],
    ["This is infеasible today.", "GG5"], // Cyrillic е
    ["The design is fea­sible.", "GG5"], // soft hyphen
    ["The design is fea​sible.", "GG5"], // zero-width space
  ];
  for (const [prose, rule] of blocked) {
    it(`blocks ${JSON.stringify(prose)} (${rule})`, () => {
      const r = checkGate(prose, gate, arch);
      expect(r.ok).toBe(false);
      expect(r.violations.map((v) => v.rule)).toContain(rule);
    });
  }
  it("still allows real catalogue names with digits and the glossary", () => {
    for (const p of ["Move {{node:api1}} to vm_t4g_micro.", "A t4g.micro is enough.", "Use vm.t4g.micro.", "Plan for N+1 behind the L7 balancer; watch p99."]) {
      const r = checkGate(p, gate, arch);
      expect(r.ok, `${p}: ${JSON.stringify(r.violations)}`).toBe(true);
    }
  });
});

describe("trace store limits", () => {
  it("caps a row's payload and keeps the AI-run id and step", () => {
    const r = capRow({ kind: "ai.architect", summary: "x".repeat(5000), payload: { aiRunId: "air_0123456789abcdef", seq: 1, kind: "start", data: { pad: "A".repeat(1_900_000) } } });
    expect(r.summary.length).toBe(500);
    expect(JSON.stringify(r.payload).length).toBeLessThan(MAX_ROW_BYTES);
    expect(r.payload).toMatchObject({ aiRunId: "air_0123456789abcdef", seq: 1, kind: "start", data: { truncated: true } });
  });
  it("rotates the JSONL file and reads only the tail on start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-traces-"));
    const file = join(dir, "traces.jsonl");
    const s = createFileStore(file, 100_000);
    for (let i = 0; i < 300; i++) await s.append({ kind: "engine", sessionId: "s-12345678", summary: `run ${i} ${"y".repeat(1000)}` });
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(statSync(file).size).toBeLessThanOrEqual(100_000);
    // a 12 MB file: only the last few MB are read back
    writeFileSync(file, `${JSON.stringify({ id: "x", kind: "engine", at: "", summary: "z".repeat(1000) })}\n`.repeat(12_000));
    const t = process.cpuUsage();
    const s2 = createFileStore(file);
    expect(cpuMs(t)).toBeLessThan(8000);
    expect((await s2.all!()).length).toBeLessThan(5000);
    expect(readFileSync(file, "utf8").length).toBeGreaterThan(10_000_000);
  });
});

describe("rate limiter", () => {
  it("allows a burst of perMin, then refills over a minute", () => {
    let now = 0;
    const l = new RateLimiter(3, () => now);
    expect([l.take("a"), l.take("a"), l.take("a"), l.take("a")]).toEqual([true, true, true, false]);
    expect(l.take("b")).toBe(true);
    now += 20_000;
    expect(l.take("a")).toBe(true);
    expect(l.take("a")).toBe(false);
  });
});

describe("API hardening", () => {
  let app: FastifyInstance;
  const traces = memTraces();
  beforeAll(async () => { delete process.env.ANTHROPIC_API_KEY; app = await buildServer({ traces, logger: false, aiRatePerMin: 1000 }); });
  afterAll(async () => { await app.close(); });
  const post = (url: string, payload: unknown, sid = "session-aaaa-1111") => app.inject({ method: "POST", url, payload: payload as Record<string, unknown>, headers: { "x-session-id": sid } });

  it("sets security headers on API and page responses", async () => {
    const r = await app.inject("/api/health");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-frame-options"]).toBe("DENY");
    expect(String(r.headers["content-security-policy"])).toContain("script-src 'self'");
  });
  it("rejects malformed designs with 400 and a safe message, never 500", async () => {
    for (const architecture of [
      { nodes: [null], edges: [], workload: {}, constraints: {} },
      { nodes: [{ id: "a" }], edges: [], workload: {}, constraints: {} },
      { nodes: [], edges: [null], workload: {}, constraints: {} },
      { nodes: [{ id: "a", type: "compute", label: { x: 1 } }], edges: [], workload: {}, constraints: {} },
    ]) {
      const r = await post("/api/engine/run", { architecture });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).not.toMatch(/Cannot|undefined|null \(/);
    }
  });
  it("rejects deep nesting before the engine sees it", async () => {
    // built as text: the test client itself cannot serialise 5,000 levels
    const a = sampleW1();
    (a.nodes[0].config as Record<string, unknown>).x = "__DEEP__";
    const payload = JSON.stringify({ architecture: a }).replace('"__DEEP__"', `${'{"d":'.repeat(5000)}1${"}".repeat(5000)}`);
    const r = await app.inject({ method: "POST", url: "/api/engine/run", payload, headers: { "content-type": "application/json", "x-session-id": "session-aaaa-1111" } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/nested too deeply/);
  });
  it("caps nodes, steps and options", async () => {
    const a = sampleW1();
    const big = { ...a, nodes: Array.from({ length: 201 }, (_, i) => ({ id: `n${i}`, type: "compute" })) };
    expect((await post("/api/engine/run", { architecture: big })).statusCode).toBe(413);
    const t = process.cpuUsage();
    const steps = Array.from({ length: 30_000 }, () => ({ kind: "scale", node: "db1", direction: "vertical" }));
    expect((await post("/api/scenario", { architecture: a, scenario: { label: "x", steps } })).statusCode).toBe(413);
    expect(cpuMs(t)).toBeLessThan(6000);
    const opt = { label: "o", steps: [], sizing: "none" };
    expect((await post("/api/ai/report", { architecture: a, options: [opt, opt, opt, opt, opt] })).statusCode).toBe(400);
    expect((await post("/api/ai/report", { architecture: a, options: [null, null] })).statusCode).toBe(400);
  });
  it("rejects unknown enum values", async () => {
    const a = sampleW1();
    expect((await post("/api/scenario", { architecture: a, scenario: { steps: [], sizing: "bogus" } })).statusCode).toBe(400);
    expect((await post("/api/scenario", { architecture: a, scenario: { steps: [{ kind: "scale", node: "db1", direction: "sideways" }] } })).statusCode).toBe(400);
    expect((await post("/api/scenario", { architecture: a, scenario: { steps: [{ kind: "billing", mode: "sometimes" }] } })).statusCode).toBe(400);
  });
  it("keeps only the two known assumption flags, as booleans", async () => {
    const r = await post("/api/ai/architect", { architecture: sampleW1(), assumptions: { pad: "A".repeat(500_000), cacheHitRatio: true } });
    expect(r.statusCode).toBe(200);
    const start = traces.rows.find((x) => (x.payload as { kind?: string })?.kind === "start");
    expect((start!.payload as { data: { assumptions: unknown } }).data.assumptions).toEqual({ cacheHitRatio: true });
    expect((await post("/api/ai/architect", { architecture: sampleW1(), assumptions: { cacheHitRatio: "yes" } })).statusCode).toBe(400);
  });
  it("/api/traces lists only the caller's rows, without session ids; a bad limit falls back to 50", async () => {
    await post("/api/engine/run", { architecture: sampleW1() }, "victim-session-1");
    await post("/api/engine/run", { architecture: sampleW1() }, "attacker-session-1");
    const mine = (await app.inject({ url: "/api/traces?limit=abc", headers: { "x-session-id": "attacker-session-1" } })).json().rows;
    expect(mine.length).toBe(1);
    expect(mine[0].sessionId).toBeUndefined();
    expect((await app.inject("/api/traces")).json().rows).toEqual([]);
  });
  it("caches that all call each other, with no store behind them, answer at once", async () => {
    const w = sampleW1(), n = 60, id = (i: number) => `c${i}`;
    const nodes = [{ ...w.nodes[0], id: "in" }, ...Array.from({ length: n }, (_, i) => ({ id: id(i), type: "memory_cache", tier: { instanceSize: "cache.small", replicas: 1 }, config: {} }))];
    const edges = [{ from: "in", to: id(0) }, ...Array.from({ length: n }, (_, i) => [1, 2, 3].filter((d) => i + d < n).map((d) => ({ from: id(i), to: id(i + d) }))).flat()].map((e) => ({ ...e, mode: "sync", traffic: "both", ratio: 1 }));
    const t = process.cpuUsage(), r = await post("/api/engine/run", { architecture: { ...w, nodes, edges } });
    expect(r.statusCode).toBe(200);
    expect(r.json().issues.some((i: { code: string }) => i.code === "CACHE_WITHOUT_STORE")).toBe(true);
    expect(cpuMs(t)).toBeLessThan(2000);
  });
  it("a component without a size gets its type's usual one, and a size that is not text is refused", async () => {
    const w = sampleW1(), bare = { ...w, nodes: w.nodes.map((n) => ({ ...n, tier: { replicas: 2 } })) };
    expect((await post("/api/ai/architect", { architecture: bare })).statusCode).toBe(200);
    expect((await post("/api/engine/run", { architecture: { ...w, nodes: w.nodes.map((n) => ({ ...n, tier: { instanceSize: 7 } })) } })).statusCode).toBe(400);
  });
  it("grounding check: many short lines answer quickly", async () => {
    const t = process.cpuUsage();
    await post("/api/grounding/check", { prose: "<\n".repeat(2_000) });
    await post("/api/grounding/check", { prose: "ab\n".repeat(1_300) });
    expect(cpuMs(t)).toBeLessThan(1500);
  });
  it("grounding check: long prose answers quickly; over 20,000 characters is refused", async () => {
    const t = process.cpuUsage();
    const r = await post("/api/grounding/check", { prose: "a".repeat(19_000) });
    expect(cpuMs(t)).toBeLessThan(1500);
    expect(r.json().violations.map((v: { rule: string }) => v.rule)).toEqual(["GG8"]);
    expect((await post("/api/grounding/check", { prose: "a".repeat(25_000) })).statusCode).toBe(413);
  });
  it("invalid JSON and wrong content types get 4xx with a short message", async () => {
    const r = await app.inject({ method: "POST", url: "/api/engine/run", payload: "{nope", headers: { "content-type": "application/json" } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBeTypeOf("string");
  });
});

describe("AI route limits", () => {
  it("the per-IP rate limit answers 429 with a JSON message", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const app = await buildServer({ traces: memTraces(), logger: false, aiRatePerMin: 2 });
    const p = () => app.inject({ method: "POST", url: "/api/ai/draft", payload: { requirement: "a web shop" }, headers: { "x-session-id": "rate-test-0001" } });
    expect([(await p()).statusCode, (await p()).statusCode]).toEqual([200, 200]);
    const r = await p();
    expect(r.statusCode).toBe(429);
    expect(r.json().error).toMatch(/Too many/);
    await app.close();
  });
});

describe("static files", () => {
  it("a relative STATIC_DIR is resolved against the working directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sc-static-"));
    writeFileSync(join(dir, "index.html"), '<!doctype html><div id="root"></div>');
    const prev = process.env.STATIC_DIR;
    const { config } = await import("../src/config");
    const before = config.staticDir;
    config.staticDir = relative(process.cwd(), dir);
    try {
      const app = await buildServer({ traces: memTraces(), logger: false });
      const r = await app.inject("/");
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('id="root"');
      await app.close();
    } finally { config.staticDir = before; if (prev === undefined) delete process.env.STATIC_DIR; else process.env.STATIC_DIR = prev; }
  });
});

describe("client IP for rate limits", () => {
  it("uses the address nginx appended, not one the client wrote into X-Forwarded-For", async () => {
    const app = await buildServer({ traces: memTraces(), logger: false, aiRatePerMin: 1 });
    const p = (xff: string) => app.inject({ method: "POST", url: "/api/ai/draft", payload: { requirement: "a web shop" }, headers: { "x-session-id": "ip-test-00001", "x-forwarded-for": xff } });
    expect((await p("1.1.1.1, 203.0.113.7")).statusCode).toBe(200);
    // the client changes its forged first entry; nginx still appends the same real address → limited
    expect((await p("9.9.9.9, 203.0.113.7")).statusCode).toBe(429);
    // a different real address has its own bucket
    expect((await p("9.9.9.9, 203.0.113.8")).statusCode).toBe(200);
    await app.close();
  });
});
