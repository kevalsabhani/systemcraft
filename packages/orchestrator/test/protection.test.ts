// How the server protects itself: limits for each person and network, engine work in worker threads with a limit of
// processor time, work that ends when nobody waits, and AI history that is deleted after its days.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { sampleW1 } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import type { AiCtx } from "../src/ai-run";
import { InProgress, RateLimiter, networkOf } from "../src/limits";
import { createFileStore } from "../src/traces";
import { Stopped, TooMuchWork, Turn, breathe, inTurn, waiting } from "../src/turn";

const KEY = "sk-ant-api03-protection-0123456789";
/** Sample 1 beside itself k times: more parts, and much more work for the Architect */
function copies(k: number): Architecture {
  const w = sampleW1(), nodes: Architecture["nodes"] = [], edges: Architecture["edges"] = [];
  for (let i = 0; i < k; i++) { for (const n of w.nodes) nodes.push({ ...structuredClone(n), id: `${n.id}_${i}` }); for (const e of w.edges) edges.push({ ...structuredClone(e), id: `${e.id}_${i}`, from: `${e.from}_${i}`, to: `${e.to}_${i}` }); }
  return { ...w, nodes, edges };
}
const rows: unknown[] = [];
const traces = { kind: "memory" as const, async append(r: unknown) { rows.push(r); }, async recent() { return []; }, async byAiRun() { return []; } } as never;
const context = (more: Partial<AiCtx> = {}): AiCtx => ({ session: "someone", traces, ...more });

describe("what a limit is counted for", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"], ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"], ["2001:DB8:1:2::9", "2001:db8:1:2::/64"], ["2001:db8::1", "2001:db8:0:0::/64"], ["2001:0db8:0000:0000:1::", "2001:db8:0:0::/64"], ["fe80::1%eth0", "fe80:0:0:0::/64"], ["::1", "0:0:0:0::/64"],
  ])("%s is %s", (ip, network) => expect(networkOf(ip)).toBe(network));
  it("use whose cost is known afterwards can go past the limit once, and is then waited for", () => {
    let now = 0; const l = new RateLimiter(30, () => now, 120);
    expect(l.open("a")).toBe(true); l.charge("a", 150); expect(l.open("a")).toBe(false); expect(l.open("b")).toBe(true);
    now += 59_000; expect(l.open("a")).toBe(false); now += 2_000; expect(l.open("a")).toBe(true);
  });
  it("requests in progress: one person, one address, then the server; a place is given back once", () => {
    const p = new InProgress({ server: 4, person: 2, address: 3 }), a = p.enter("ann", "home") as () => void;
    p.enter("ann", "home"); expect(p.enter("ann", "cafe")).toBe("person");
    p.enter("bob", "home"); expect(p.enter("cid", "home")).toBe("address");
    p.enter("cid", "cafe"); expect(p.enter("dan", "work")).toBe("server");
    a(); a(); expect(p.total).toBe(3); expect(p.enter("ann", "home")).toBeTypeOf("function");
  });
});

describe("a turn of engine work", () => {
  const spin = (ms: number) => { const t = performance.now(); while (performance.now() - t < ms); };
  it("ends at its limit of processor time; waiting for the model does not count", async () => {
    const t = new Turn(60);
    await inTurn(t, async () => { await waiting(() => new Promise((r) => setTimeout(r, 200))); await breathe(); });
    expect(t.usedMs).toBeLessThan(60);
    await expect(inTurn(t, async () => { for (;;) { spin(10); await breathe(); } })).rejects.toBeInstanceOf(TooMuchWork);
  });
  it("ends when nobody waits", async () => {
    const t = new Turn(); setTimeout(() => { t.stopped = true; }, 20);
    await expect(inTurn(t, async () => { for (;;) { spin(3); await breathe(); } })).rejects.toBeInstanceOf(Stopped);
  });
});

describe("worker threads", () => {
  let here: import("../src/pool").Pool, there: import("../src/pool").Pool, Pool: typeof import("../src/pool").Pool;
  beforeAll(async () => { ({ Pool } = await import("../src/pool")); here = new Pool({ threads: 0, limitMs: 60_000 }); there = new Pool({ threads: 1, limitMs: 60_000 }); });
  afterAll(async () => { await here.close(); await there.close(); });
  const plain = (x: unknown) => JSON.parse(JSON.stringify(x).replace(/air_[0-9a-f]{16}/g, "air"));
  it("give the same answers as the server's own thread, and record the same steps", async () => {
    const w1 = sampleW1();
    for (const [name, args] of [["advisor", [w1, "Compare NoSQL for a 3x surge"]], ["architect", [w1, {}]], ["draft", ["A shop with 200 requests a second"]], ["scenario", [w1, { label: "x", steps: [], sizing: "optimise" }]]] as const) {
      rows.length = 0; const a = await here.run(name, context(), args as never), one = plain(rows);
      rows.length = 0; const said: string[] = []; const b = await there.run(name, context({ progress: (t) => said.push(t) }), args as never);
      expect(plain(b), name).toEqual(plain(a)); expect(plain(rows), name).toEqual(one); if (name === "architect") expect(said.length).toBeGreaterThan(0);
    }
  });
  it("leave this thread free, tell how long they worked, and stop when the person leaves", async () => {
    const stop = new AbortController(); let used = 0, ticks = 0;
    const tick = setInterval(() => ticks++, 10);
    const run = there.run("architect", context({ stopped: stop.signal }), [copies(8), {}], (ms) => { used = ms; });
    setTimeout(() => stop.abort(), 600);
    await expect(run).rejects.toBeInstanceOf(Stopped); clearInterval(tick);
    expect(used).toBeGreaterThan(100); expect(used).toBeLessThan(5_000); expect(ticks).toBeGreaterThan(20);
  });
  it("end work past its limit, and go on with other work", async () => {
    const small = new Pool({ threads: 1, limitMs: 150 });
    const [hard, easy] = await Promise.allSettled([small.run("architect", context(), [copies(8), {}]), small.run("draft", context(), ["A small shop"])]);
    expect(hard).toMatchObject({ status: "rejected", reason: expect.any(TooMuchWork) }); expect(easy.status).toBe("fulfilled"); await small.close();
  });
  it("a stuck or broken thread is replaced", async () => {
    const p = new Pool({ threads: 1, limitMs: 60_000, silentMs: 40 }); // it cannot even start in 40 ms
    await expect(p.run("draft", context(), ["A small shop"])).rejects.toBeInstanceOf(TooMuchWork); await p.close();
    const q = new Pool({ threads: 1, limitMs: 60_000 }), run = q.run("architect", context(), [copies(8), {}]);
    void (q as unknown as { threads: { worker: import("node:worker_threads").Worker }[] }).threads[0].worker.terminate();
    await expect(run).rejects.toThrow("stopped unexpectedly");
    expect((await q.run("draft", context(), ["A small shop"])).label).toBe("template"); await q.close();
  });
  it("tell a bad request from a failure", async () => { await expect(there.run("report", context(), [sampleW1(), []])).rejects.toSatisfy((e: Error) => e.constructor.name === "BadRequest" && e.message.includes("two options")); });
});

describe("the server with threads", () => {
  let app: FastifyInstance, port = 0;
  const bodies: { messages: { role: string; content: unknown }[] }[] = [], reply = (content: object[], stop = "end_turn") => ({ id: "m", type: "message", role: "assistant", model: "m", content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 100 } });
  let hold = 0;
  const provider = createServer((req, res) => { let raw = ""; req.on("data", (d) => (raw += d)); req.on("end", () => {
    const b = JSON.parse(raw); bodies.push(b);
    const used = JSON.stringify(b.messages).includes("tool_result");
    setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(used || !b.tools ? reply([{ type: "text", text: JSON.stringify({ markdown: `It is {{verdict:base}}. ${KEY}`, options: null, recommended: null }) }]) : reply([{ type: "tool_use", id: "t1", name: b.tools[0].name, input: {} }], "tool_use"))); }, hold);
  }); });
  beforeAll(async () => {
    await new Promise<void>((r) => provider.listen(0, "127.0.0.1", () => r()));
    vi.resetModules(); process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
    const { buildServer } = await import("../src/server");
    app = await buildServer({ traces, logger: false, threads: 1, aiRatePerMin: 0, workSeconds: 10, workSecondsPerMin: 90 });
    await app.listen({ port: 0, host: "127.0.0.1" }); port = (app.server.address() as AddressInfo).port;
  });
  afterAll(async () => { await app.close(); provider.closeAllConnections(); provider.close(); delete process.env.ANTHROPIC_BASE_URL; });
  const post = (url: string, payload: object, h: Record<string, string> = {}) => app.inject({ method: "POST", url, payload, headers: { "x-session-id": "browser-0001", ...h } });

  it("an answer by AI: its tools run in the thread, and the key is in no step", async () => {
    rows.length = 0;
    const r = await post("/api/ai/advisor", { architecture: sampleW1(), question: `My key is ${KEY}. Is it safe?` }, { "x-ai-key": KEY });
    expect(r.statusCode).toBe(200); expect(r.json().usage).toMatchObject({ inputTokens: expect.any(Number) }); expect(r.json().usage.inputTokens).toBe(bodies.length * 1000);
    const result = bodies.flatMap((b) => b.messages).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((c) => c.type === "tool_result");
    expect(result).toBeDefined(); expect(rows.length).toBeGreaterThan(3); expect(JSON.stringify(rows)).not.toContain(KEY);
    expect((await app.inject("/metrics")).body).toMatch(/systemcraft_gate_checks_total\{[^}]*\} [1-9]/);
  });
  it("work ends when the person closes the page", async () => {
    hold = 3_000; const before = bodies.length;
    const req = request({ port, host: "127.0.0.1", method: "POST", path: "/api/ai/advisor", headers: { "content-type": "application/json", "x-session-id": "browser-0002", "x-ai-key": KEY } });
    req.on("error", () => {}); req.end(JSON.stringify({ architecture: sampleW1(), question: "Is it safe?" }));
    const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 500; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error("timed out"); };
    const busy = async () => Number(/systemcraft_ai_in_flight (\d+)/.exec((await app.inject("/metrics")).body)![1]);
    await until(async () => bodies.length > before && (await busy()) === 1);
    const t = performance.now(); req.destroy(); await until(async () => (await busy()) === 0);
    expect(performance.now() - t).toBeLessThan(1_500); hold = 0;
    expect((await app.inject("/metrics")).body).toContain('systemcraft_work_ended_total{reason="stopped"} 1');
  });
  it("one person cannot fill the server, and says what to do", async () => {
    hold = 400;
    const all = await Promise.all(Array.from({ length: 5 }, () => post("/api/ai/advisor", { architecture: sampleW1(), question: "Is it safe?" }, { "x-ai-key": KEY }))); hold = 0;
    expect(all.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 429, 429]);
    expect(all.find((r) => r.statusCode === 429)!.json().error).toContain("already have several");
  });
  it("too hard a design is refused in plain words, and its address waits after much use", async () => {
    const hard = () => post("/api/ai/architect", { architecture: copies(18) });
    const r = await hard(); expect(r.statusCode).toBe(422); expect(r.json().error).toContain("more computing time than one request may use here (10 seconds)");
    expect((await post("/api/engine/run", { architecture: sampleW1() })).statusCode).toBe(200);
  }, 30_000);
  it("answers are not cached, and HTTPS is kept to once it was used", async () => {
    const plainly = await app.inject("/healthz"), secure = await app.inject({ url: "/api/health", headers: { "x-forwarded-proto": "https" } });
    expect(plainly.headers["cache-control"]).toBe("no-store"); expect(plainly.headers["strict-transport-security"]).toBeUndefined();
    expect(secure.headers["cache-control"]).toBe("no-store"); expect(secure.headers["strict-transport-security"]).toBe("max-age=31536000");
  });
});

describe("AI history", () => {
  it("is deleted from the file, the old file and memory after its days", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "sc-history-")), "traces.jsonl"), now = Date.now(), at = (days: number) => new Date(now - days * 86_400_000).toISOString();
    const row = (days: number) => `${JSON.stringify({ id: `d${days}`, kind: "ai.advisor", at: at(days), sessionId: "s", summary: `asked ${days} days ago` })}\n`;
    writeFileSync(file, row(40) + row(31) + "not json\n" + row(29)); writeFileSync(`${file}.1`, row(90));
    const s = createFileStore(file); await s.purge!(30);
    expect(readFileSync(file, "utf8")).toBe(row(29)); expect(readFileSync(`${file}.1`, "utf8")).toBe("");
    expect((await s.recent(9)).map((r) => r.id)).toEqual(["d29"]);
    await s.append({ kind: "x", summary: "new" }); expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
  });
});
