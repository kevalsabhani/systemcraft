// Load test for an HTTP server. Requests arrive at random times at a fixed rate, whether or not earlier ones have been
// answered, and each is timed from the moment it was due. A server that falls behind therefore shows it.
//
//   npx tsx eval/bench/http-load.ts http://127.0.0.1:8080                     SystemCraft itself, against its targets
//   npx tsx eval/bench/http-load.ts http://10.0.1.5:3000/work --rates 50,100  any URL: a benchmark of an instance size
//
// Options: --rates 25,50,100,200  requests a second, one step each    --seconds 8  length of a step
//          --p95 300  the target in ms    --must 50  exits 1 unless the target holds up to this rate
// Never point it at a server that people are using, or at one you may not test.
import { readFileSync } from "node:fs";
import { Agent, request } from "node:http";
import { Agent as TlsAgent, request as tlsRequest } from "node:https";

const args = process.argv.slice(2), opt = (k: string, d: string) => (args.includes(`--${k}`) ? args[args.indexOf(`--${k}`) + 1] : d);
if (!args[0] || args[0].startsWith("--")) { console.error("usage: http-load.ts URL [--rates 25,50,100] [--seconds 8] [--p95 300] [--must 50]"); process.exit(2); }
const base = new URL(args[0]), rates = opt("rates", "25,50,100,200,400").split(",").map(Number), seconds = Number(opt("seconds", "8")), target = Number(opt("p95", "300")), must = Number(opt("must", "0"));
if (![...rates, seconds, target].every((x) => x > 0)) { console.error("rates, seconds and p95 must be numbers above 0"); process.exit(2); }
const tls = base.protocol === "https:", agent = tls ? new TlsAgent({ keepAlive: true, maxSockets: 512 }) : new Agent({ keepAlive: true, maxSockets: 512 });

interface Kind { name: string; share: number; method: string; path: string; body?: string }
const golden = () => readFileSync(new URL("../../deploy/golden-w1.json", import.meta.url), "utf8");
const own = base.pathname === "/";
const kinds: Kind[] = own
  ? [{ name: "engine run", share: 0.7, method: "POST", path: "/api/engine/run", body: golden() }, { name: "web page", share: 0.2, method: "GET", path: "/" }, { name: "self-check", share: 0.1, method: "GET", path: "/healthz" }]
  : [{ name: base.pathname, share: 1, method: "GET", path: base.pathname + base.search }];

const send = (k: Kind) => new Promise<boolean>((done) => {
  const r = (tls ? tlsRequest : request)({ agent, host: base.hostname, port: base.port || (tls ? 443 : 80), method: k.method, path: k.path, timeout: 30_000, headers: k.body ? { "content-type": "application/json", "content-length": Buffer.byteLength(k.body) } : {} },
    (res) => { res.resume(); res.on("end", () => done((res.statusCode ?? 500) < 400)); res.on("error", () => done(false)); });
  r.on("timeout", () => r.destroy()); r.on("error", () => done(false));
  r.end(k.body);
});
const pct = (xs: number[], q: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] : NaN);

for (const k of kinds) if (!(await send(k))) { console.error(`${k.method} ${k.path} does not answer`); process.exit(2); }
console.log(`| Requests a second | Kind | p50 ms | p95 ms | p99 ms | Failed | |\n|---|---|---|---|---|---|---|`);
let held = 0, still = true;
for (const rate of rates) {
  const times = new Map(kinds.map((k) => [k.name, [] as number[]])), failed = new Map(kinds.map((k) => [k.name, 0])), open: Promise<void>[] = [];
  const start = performance.now();
  for (let due = 0; ; ) {
    due += (-Math.log(1 - Math.random()) / rate) * 1000;
    if (due > seconds * 1000) break;
    const wait = start + due - performance.now();
    if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    let x = Math.random(); const k = kinds.find((c) => (x -= c.share) < 0) ?? kinds[0];
    open.push(send(k).then((ok) => { if (ok) times.get(k.name)!.push(performance.now() - start - due); else failed.set(k.name, failed.get(k.name)! + 1); }));
  }
  await Promise.all(open);
  let ok = true;
  for (const k of kinds) {
    const xs = times.get(k.name)!.sort((a, b) => a - b), bad = failed.get(k.name)!, fine = pct(xs, 0.95) <= target && bad === 0;
    if (k === kinds[0]) ok = fine;
    console.log(`| ${rate} | ${k.name} | ${pct(xs, 0.5).toFixed(1)} | ${pct(xs, 0.95).toFixed(1)} | ${pct(xs, 0.99).toFixed(1)} | ${bad} | ${k === kinds[0] ? (fine ? "within the target" : "over the target") : ""} |`);
  }
  if (ok && still) held = rate; else still = false;
}
console.log(`\nThe 95th percentile of "${kinds[0].name}" stays under ${target} ms up to ${held} requests a second${held === rates.at(-1) ? ", the most tried" : ""}.`);
agent.destroy();
process.exit(held >= must ? 0 : 1);
