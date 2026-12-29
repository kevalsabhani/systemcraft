// Metrics, and the backup and health check scripts run for real against temporary folders and a stand-in server.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server";
import { VERSION } from "@systemcraft/knowledge";
import { config } from "../src/config";
import { count, observe, renderMetrics, resetMetrics } from "../src/metrics";

const deploy = resolve(__dirname, "../../../deploy");
const run = (script: string, args: string[], env: Record<string, string>) => new Promise<{ code: number; out: string }>((done) =>
  execFile("bash", [join(deploy, script), ...args], { env: { PATH: process.env.PATH!, ...env } }, (e, so, se) => done({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, out: so + se })));

describe("GET /metrics", () => {
  let app: FastifyInstance;
  beforeAll(async () => { resetMetrics(); app = await buildServer({ logger: false }); });
  afterAll(() => app.close());

  it("counts requests by route pattern and status, and unknown paths as one", async () => {
    await app.inject("/healthz");
    for (const p of ["/api/none/1", "/api/none/2"]) await app.inject(p);
    const text = (await app.inject("/metrics")).body;
    expect(text).toContain('systemcraft_http_requests_total{status="2xx",route="/healthz"} 1');
    expect(text).not.toContain("none/1");
    expect(text).toMatch(/systemcraft_spend_today_usd \d/);
  });
  it("passes on the site's notice, and nothing when there is none", async () => {
    expect((await app.inject("/api/health")).json()).not.toHaveProperty("notice");
    config.siteNotice = "Closed on Sunday";
    try { expect((await app.inject("/api/health")).json().notice).toBe("Closed on Sunday"); } finally { config.siteNotice = ""; }
  });
  it("says where to report a problem, once that is set", async () => {
    expect((await app.inject("/api/health")).json()).not.toHaveProperty("reportUrl");
    config.reportUrl = "mailto:help@example.com";
    try { expect((await app.inject("/api/health")).json().reportUrl).toBe("mailto:help@example.com"); } finally { config.reportUrl = ""; }
  });
  it("is hidden from other machines", async () => {
    expect((await app.inject({ url: "/metrics", remoteAddress: "10.1.2.3" })).statusCode).toBe(404);
    // nginx on this machine forwards the client's address
    expect((await app.inject({ url: "/metrics", headers: { "x-forwarded-for": "10.1.2.3" } })).statusCode).toBe(404);
  });
  it("believes the address that Render's proxies saw, not one a visitor made up", async () => {
    const before = config.trustProxy; config.trustProxy = /TRUST_PROXY\n\s+value: (\S+)/.exec(readFileSync(join(deploy, "../render.yaml"), "utf8"))![1];
    const render = await buildServer({ logger: false }); config.trustProxy = before;
    render.get("/who", async (req) => ({ ip: req.ip, protocol: req.protocol }));
    // the visitor's own header comes first, then what Cloudflare and Render add
    const from = (forwarded: string) => ({ remoteAddress: "10.1.2.3", headers: { "x-forwarded-for": forwarded, "x-forwarded-proto": "https" } });
    try {
      for (const chain of ["127.0.0.1, 203.0.113.7, 172.68.1.1, 10.9.9.9", "127.0.0.1, 203.0.113.7, 172.68.1.1", "127.0.0.1, 203.0.113.7", "203.0.113.7"])
        expect((await render.inject({ url: "/who", ...from(chain) })).json(), chain).toEqual({ ip: "203.0.113.7", protocol: "https" });
      expect((await render.inject({ url: "/metrics", ...from("127.0.0.1, 203.0.113.7, 172.68.1.1") })).statusCode).toBe(404);
    } finally { await render.close(); }
  });
  it("keeps durations as a Prometheus histogram", () => {
    for (const s of [0.004, 0.2, 200]) observe("systemcraft_http_request_seconds", { route: "/t" }, s);
    const text = renderMetrics();
    expect(text).toContain("# TYPE systemcraft_http_request_seconds histogram");
    for (const line of ['_bucket{route="/t",le="0.01"} 1', '_bucket{route="/t",le="0.3"} 2', '_bucket{route="/t",le="120"} 2', '_bucket{route="/t",le="+Inf"} 3', '_count{route="/t"} 3']) expect(text).toContain(`systemcraft_http_request_seconds${line}`);
  });
  it("cannot be broken by a label value", () => {
    count("systemcraft_llm_calls_total", { outcome: 'a"b\nc' });
    expect(renderMetrics()).toContain('{outcome="a_b_c"}');
  });
});

const hasGpg = spawnSync("gpg", ["--version"]).status === 0;
const dirs: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "sc-ops-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("backup.sh", () => {
  const setup = () => {
    const root = temp(), data = join(root, "data"), store = join(root, "backups");
    mkdirSync(join(data, "designs"), { recursive: true });
    writeFileSync(join(data, "spend.jsonl"), '{"t":"day"}\n');
    writeFileSync(join(data, "designs", "a b.json"), "{}");
    return { root, data, store, env: { DATA_DIR: data, BACKUP_DIR: store, SERVICE: "", BACKUP_KEEP: "2" } };
  };
  it("restores exactly what was backed up, and keeps what it replaced", async () => {
    const t = setup();
    expect((await run("backup.sh", ["run"], t.env)).code).toBe(0);
    const [file] = readdirSync(t.store);
    writeFileSync(join(t.data, "spend.jsonl"), "changed");
    rmSync(join(t.data, "designs"), { recursive: true });
    const r = await run("backup.sh", ["restore", file], t.env);
    expect(r.out).toContain("restored");
    expect(readFileSync(join(t.data, "spend.jsonl"), "utf8")).toBe('{"t":"day"}\n');
    expect(readFileSync(join(t.data, "designs", "a b.json"), "utf8")).toBe("{}");
    const kept = readdirSync(t.root).find((f) => f.startsWith("data.before-restore-"))!;
    expect(readFileSync(join(t.root, kept, "spend.jsonl"), "utf8")).toBe("changed");
  });
  it("refuses a damaged backup and leaves the data alone", async () => {
    const t = setup();
    await run("backup.sh", ["run"], t.env);
    const [file] = readdirSync(t.store);
    truncateSync(join(t.store, file), 80);
    expect((await run("backup.sh", ["verify"], t.env)).code).not.toBe(0);
    const r = await run("backup.sh", ["restore", file], t.env);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("nothing was changed");
    expect(existsSync(join(t.data, "spend.jsonl"))).toBe(true);
  });
  it.skipIf(!hasGpg)("encrypts with a key file, restores with it, and neither reads nor changes anything without it", async () => {
    const t = setup(), key = join(t.root, "key"), env = { ...t.env, BACKUP_KEY_FILE: key };
    expect((await run("backup.sh", ["run"], env)).out).toContain("key file"); // missing key: no plain backup instead
    expect(existsSync(t.store) ? readdirSync(t.store) : []).toEqual([]);
    writeFileSync(key, "correct horse battery staple\n");
    expect((await run("backup.sh", ["run"], env)).code).toBe(0);
    const [file, ...rest] = readdirSync(t.store);
    expect(file).toMatch(/\.tar\.gz\.gpg$/); expect(rest).toEqual([]);
    expect(readFileSync(join(t.store, file)).includes("spend.jsonl")).toBe(false);
    writeFileSync(join(t.data, "spend.jsonl"), "changed");
    expect((await run("backup.sh", ["restore", file], t.env)).out).toContain("encrypted");
    writeFileSync(join(t.root, "other"), "wrong");
    expect((await run("backup.sh", ["restore", file], { ...env, BACKUP_KEY_FILE: join(t.root, "other") })).out).toContain("nothing was changed");
    expect(readFileSync(join(t.data, "spend.jsonl"), "utf8")).toBe("changed");
    expect((await run("backup.sh", ["restore", file], env)).code).toBe(0);
    expect(readFileSync(join(t.data, "spend.jsonl"), "utf8")).toBe('{"t":"day"}\n');
  });
  it.skipIf(!hasGpg || spawnSync("rsync", ["--version"]).status !== 0)("copies only encrypted backups elsewhere, and notes when", async () => {
    const t = setup(), key = join(t.root, "key"), away = join(t.root, "away"), mark = join(t.store, ".copied");
    mkdirSync(away); writeFileSync(key, "correct horse battery staple\n");
    const plain = await run("backup.sh", ["run"], { ...t.env, BACKUP_COPY_TO: away });
    expect(plain.code).not.toBe(0);
    expect(plain.out).toContain("Set BACKUP_KEY_FILE");
    expect(readdirSync(away)).toEqual([]);
    expect(readdirSync(t.store).filter((f) => f.endsWith(".tar.gz"))).toHaveLength(1); // the one here is still made
    const env = { ...t.env, BACKUP_COPY_TO: away, BACKUP_KEY_FILE: key };
    expect((await run("backup.sh", ["run"], { ...env, BACKUP_COPY_TO: join(t.root, "gone", "gone") })).code).not.toBe(0);
    expect((await run("backup.sh", ["run", "--local"], env)).code).toBe(0);
    expect(statSync(mark).mtimeMs).toBe(0);
    expect((await run("backup.sh", ["run"], env)).code).toBe(0);
    expect(readdirSync(away)).toHaveLength(1);
    expect(statSync(mark).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
    await run("backup.sh", ["run"], t.env);
    expect(existsSync(mark)).toBe(false); // no longer copied, so nothing to warn about
  });
  it("keeps the newest BACKUP_KEEP, and backs up an empty folder", async () => {
    const t = setup();
    rmSync(t.data, { recursive: true }); mkdirSync(t.data);
    for (let i = 0; i < 3; i++) expect((await run("backup.sh", ["run"], t.env)).out).toContain("backup:");
    expect(readdirSync(t.store).filter((f) => f.endsWith(".tar.gz"))).toHaveLength(2);
    expect((await run("backup.sh", ["run"], { ...t.env, BACKUP_KEEP: "0" })).code).not.toBe(0);
  });
});

describe("healthcheck.sh", () => {
  let server: Server, url = "", status = 200, metrics = "", alerts: string[] = [], hookStatus = 200;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/hook") { let b = ""; req.on("data", (c) => { b += c; }); req.on("end", () => { if (hookStatus === 200) alerts.push(JSON.parse(b).text); res.writeHead(hookStatus).end(); }); return; }
      if (req.url === "/metrics") return void res.end(metrics);
      res.writeHead(status).end("{}");
    });
    await new Promise<void>((d) => server.listen(0, "127.0.0.1", d));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((d) => server.close(d)));
  const env = () => { const root = temp(); alerts = []; status = 200; metrics = ""; hookStatus = 200; return { HEALTH_URL: url, STATE_DIR: join(root, "state"), DATA_DIR: root, BACKUP_DIR: join(root, "none"), ALERT_WEBHOOK_URL: `${url}/hook`, MIN_FREE_PCT: "0" }; };
  const check = (e: Record<string, string>) => run("healthcheck.sh", [], e);

  it("alerts once when it breaks and once when it recovers", async () => {
    const e = env();
    expect((await check(e)).code).toBe(0);
    status = 500;
    await check(e); await check(e);
    status = 200;
    await check(e); await check(e);
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toContain("Golden sample");
    expect(alerts[1]).toContain("working again");
  });
  it("reports server and AI errors since the last check, also after a restart", async () => {
    const e = env();
    const m = (all: number, bad: number, ok: number, err: number) => { metrics = `systemcraft_http_requests_total{status="2xx",route="/"} ${all - bad}\nsystemcraft_http_requests_total{status="5xx",route="/"} ${bad}\nsystemcraft_llm_calls_total{outcome="ok"} ${ok}\nsystemcraft_llm_calls_total{outcome="error"} ${err}\n`; };
    m(1000, 0, 50, 0); expect((await check(e)).code).toBe(0);
    m(1100, 10, 52, 6);
    const r = await check(e);
    expect(r.out).toContain("10 of the last 100 requests");
    expect(r.out).toContain("6 of the last 8 calls");
    m(30, 0, 0, 0); expect((await check(e)).code).toBe(0); // counters went back to zero
  });
  it("stays quiet when people's own keys are refused", async () => {
    const e = env();
    metrics = 'systemcraft_llm_calls_total{outcome="refused"} 40\nsystemcraft_llm_calls_total{outcome="ok"} 2\n'; await check(e);
    metrics = 'systemcraft_llm_calls_total{outcome="refused"} 90\nsystemcraft_llm_calls_total{outcome="ok"} 2\n';
    expect((await check(e)).code).toBe(0); expect(alerts).toEqual([]);
  });
  it("sends the alert later when the webhook was down", async () => {
    const e = env();
    status = 503; hookStatus = 500;
    await check(e);
    hookStatus = 200;
    await check(e);
    expect(alerts).toHaveLength(1);
  });
  it("reports a missing server and an old backup", async () => {
    const e = env();
    mkdirSync(e.BACKUP_DIR);
    const f = join(e.BACKUP_DIR, "systemcraft-1.tar.gz"); writeFileSync(f, ""); utimesSync(f, 1, 1);
    const r = await check({ ...e, HEALTH_URL: "http://127.0.0.1:1" });
    expect(r.out).toContain("does not answer");
    expect(r.out).toContain("no backup from the last 26 hours");
    expect(r.out).not.toContain("copied");
    const mark = join(e.BACKUP_DIR, ".copied"); writeFileSync(mark, ""); utimesSync(mark, 1, 1);
    expect((await check(e)).out).toContain("No backup was copied to the other machine");
  });
});

describe("the release", () => {
  const root = resolve(__dirname, "../../..");
  it("has one version everywhere", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
    expect((JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { version: string }).version).toBe(pkg.version);
  });
  it("links only to files that exist", () => {
    const broken: string[] = [];
    for (const f of ["README.md", "DEPLOY.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md", ...readdirSync(join(root, "docs")).filter((n) => n.endsWith(".md")).map((n) => `docs/${n}`)])
      for (const m of readFileSync(join(root, f), "utf8").matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g))
        if (!m[1].startsWith("../../") && !existsSync(resolve(join(root, f), "..", m[1]))) broken.push(`${f}: ${m[1]}`);
    expect(broken).toEqual([]);
  });
});
