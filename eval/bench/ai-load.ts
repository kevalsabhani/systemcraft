// Load test of the AI routes, with a stand-in for the AI provider on this machine: no credits are spent. Many people ask
// at once while others improve large designs, and the page's own requests must stay fast. About 30 seconds.
//
//   npm run build:server && npx tsx eval/bench/ai-load.ts [--people 30] [--seconds 20] [--p95 300]
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleW1 } from "@systemcraft/engine";

const args = process.argv.slice(2), opt = (k: string, d: number) => { const v = args.includes(`--${k}`) ? Number(args[args.indexOf(`--${k}`) + 1]) : d; if (!(v > 0)) { console.error(`--${k} must be a number above 0`); process.exit(2); } return v; };
const people = opt("people", 30), seconds = opt("seconds", 20), target = opt("p95", 300), PORT = 8095, KEY = "sk-ant-api03-load-test-0000";
const model = createServer((req, res) => req.resume().on("end", () => setTimeout(() => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 5000, output_tokens: 500 }, content: [{ type: "text", text: JSON.stringify({ markdown: "This design is {{verdict:base}}.", options: null, recommended: null, plans: [] }) }] }));
}, 2_000 + Math.random() * 3_000)));
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const server = spawn("node", ["dist/server.js"], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PORT: String(PORT), HOST: "127.0.0.1", TRUST_PROXY: "loopback", DATA_DIR: mkdtempSync(join(tmpdir(), "sc-load-")), ANTHROPIC_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}` } });

const w1 = sampleW1(), large = { ...w1, nodes: Array.from({ length: 18 }, (_, i) => w1.nodes.map((n) => ({ ...n, id: `${n.id}_${i}` }))).flat(), edges: Array.from({ length: 18 }, (_, i) => w1.edges.map((e) => ({ ...e, id: `${e.id}_${i}`, from: `${e.from}_${i}`, to: `${e.to}_${i}` }))).flat() };
interface Answer { status: number; ms: number; body: string }
/** each person has their own network address, as nginx would pass it on */
const send = (who: number, method: string, path: string, body?: unknown, key = true) => new Promise<Answer>((done) => {
  const t = performance.now(), end = (status: number, text = "") => done({ status, ms: performance.now() - t, body: text });
  const r = request({ host: "127.0.0.1", port: PORT, method, path, headers: { "content-type": "application/json", "x-session-id": `load-test-${String(who).padStart(4, "0")}`, "x-forwarded-for": `198.51.100.${who % 250}`, ...(key ? { "x-ai-key": KEY, "x-ai-daily-usd": "100" } : {}) } },
    (res) => { let text = ""; res.on("data", (d) => (text += d)); res.on("end", () => end(res.statusCode ?? 0, text)); });
  r.on("error", () => end(0)); r.end(body === undefined ? undefined : JSON.stringify(body));
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; (await send(0, "GET", "/healthz")).status !== 200; i++) { if (i > 100) { console.error("the server did not start"); process.exit(1); } await wait(200); }

const until = performance.now() + seconds * 1000, answers: (Answer & { what: string })[] = [], quick: number[] = [];
let failed = 0;
const loop = async (what: string, one: () => Promise<Answer>, pause: number) => { await wait(Math.random() * 1000); while (performance.now() < until) { const a = await one(); answers.push({ ...a, what }); await wait(a.status === 200 ? pause : 2_000); } };
await Promise.all([
  ...Array.from({ length: people }, (_, i) => loop("question", () => send(i + 1, "POST", "/api/ai/advisor", { architecture: w1, question: "Would NoSQL cope better with a 3x surge?" }), 500)),
  ...Array.from({ length: 3 }, (_, i) => loop("improve 72 parts", () => send(200 + i, "POST", "/api/ai/architect", { architecture: large }, false), 100)),
  (async () => { while (performance.now() < until) { const a = await send(240, "POST", "/api/engine/run", { architecture: w1 }); if (a.status === 200) quick.push(a.ms); else failed++; await wait(100); } })(),
]);
const pct = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? NaN; };
for (const what of new Set(answers.map((a) => a.what))) {
  const of = answers.filter((a) => a.what === what), ok = of.filter((a) => a.status === 200), refused = of.filter((a) => a.status === 429 || a.status === 422);
  if (of.length > ok.length + refused.length) failed += of.length - ok.length - refused.length;
  console.log(`${what}: ${ok.length} answered (${ok.filter((a) => a.body.includes('"label":"llm"')).length} by the stand-in model), median ${(pct(ok.map((a) => a.ms), 0.5) / 1000).toFixed(1)} s, 95th percentile ${(pct(ok.map((a) => a.ms), 0.95) / 1000).toFixed(1)} s; ${refused.length} told to wait; ${of.length - ok.length - refused.length} failed`);
}
const p95 = pct(quick, 0.95), fine = p95 <= target && failed === 0 && quick.length > 20;
console.log(`meanwhile an engine run: median ${pct(quick, 0.5).toFixed(0)} ms, 95th percentile ${p95.toFixed(0)} ms (target ${target} ms), ${failed} failed`);
let peak = ""; try { peak = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${server.pid}/status`, "utf8"))?.[1] ?? ""; } catch { /* not Linux */ }
if (peak) console.log(`the server used at most ${Math.round(Number(peak) / 1024)} MB of memory`);
console.log(fine ? "passed" : "FAILED");
server.kill(); model.closeAllConnections(); model.close();
process.exit(fine ? 0 : 1);
