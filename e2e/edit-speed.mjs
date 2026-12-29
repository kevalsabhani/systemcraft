// Edit speed: recompute time in Chromium. Loads the generated 50-node design, changes a replica count
// 50 times after 5 warm-up changes, and times each change from the click to the updated cost badge in the top bar.
// The clock runs inside the page (performance.now around the DOM update), so browser-driver round trips are not
// counted. Pass: under 100 ms at the 95th percentile.
//
//   npm install --no-save playwright-core
//   CPU=4 slows the page's processor four times, as an older laptop would.
//   CHROME_PATH=/path/to/chrome npm run e2e:edit-speed -- [http://127.0.0.1:8080/] [eval/EDIT-SPEED.json]
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import { generated50 } from "../packages/engine/src/samples.ts";
import { ENGINE_VERSION } from "../packages/engine/src/util.ts";

const base = (process.argv[2] ?? "http://127.0.0.1:8080/").replace(/#.*$/, "");
const out = process.argv[3] ?? "eval/EDIT-SPEED.json";
const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const cpu = Number(process.env.CPU ?? 1);
if (cpu > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpu });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${base}#design=${enc(generated50())}&notour`);
await page.waitForTimeout(2500);
await page.locator(".react-flow__node", { hasText: "API 9" }).first().click();
await page.waitForTimeout(500);

const times = await page.evaluate(async ({ warmup, timed }) => {
  const plus = document.querySelector('button[aria-label="Add one"]');
  const minus = document.querySelector('button[aria-label="Remove one"]');
  if (!plus || !minus) throw new Error("replica buttons not found");
  // the top bar's monthly cost: the first figure that changes with a replica count
  const badge = [...document.querySelectorAll('[data-tour="bar"] span')].find((s) => /\$[\d,]+\.\d\d\/mo/.test(s.textContent ?? "") && s.children.length <= 2);
  if (!badge) throw new Error("cost badge not found");
  const once = (btn) => new Promise((resolve) => {
    const before = badge.textContent;
    const t0 = performance.now();
    const obs = new MutationObserver(() => {
      if (badge.textContent !== before) { obs.disconnect(); resolve(performance.now() - t0); }
    });
    obs.observe(badge, { childList: true, subtree: true, characterData: true });
    btn.click();
    setTimeout(() => { obs.disconnect(); resolve(3000); }, 3000); // the figure never came: counted at the full wait, not left out
  });
  const xs = [];
  for (let i = 0; i < warmup + timed; i++) {
    const ms = await once(i % 2 === 0 ? plus : minus);
    if (i >= warmup) xs.push(ms);
    await new Promise((r) => setTimeout(r, 30));
  }
  return xs;
}, { warmup: 5, timed: 50 });

const ok = times.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
const q = (p) => ok[Math.min(ok.length - 1, Math.floor(p * ok.length))];
const result = { metric: "edit speed", design: "generated50 (50 nodes)", cpu_slowdown: cpu, changes: times.length, measured: ok.length, p50_ms: +q(0.5).toFixed(1), p95_ms: +q(0.95).toFixed(1), max_ms: +ok[ok.length - 1].toFixed(1), target_p95_ms: 100, pass: q(0.95) < 100, errors };
console.log(JSON.stringify(result));
if (out) writeFileSync(out, JSON.stringify({ ...result, measuredAt: new Date().toISOString(), engineVersion: ENGINE_VERSION, userAgent: await page.evaluate(() => navigator.userAgent) }, null, 2) + "\n");
await browser.close();
process.exit(result.pass && !errors.length ? 0 : 1);
