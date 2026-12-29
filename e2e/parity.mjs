// Parity: determinism across builds. Runs every golden fixture in Node and in Chromium (the engine
// bundled for the browser) and compares each result digest and run hash. Pass: every digest identical.
//
//   npm install --no-save playwright-core
//   CHROME_PATH=/path/to/chrome npx tsx e2e/parity.mjs [out.json]
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GOLDEN } from "../eval/golden/cases.ts";
import { ENGINE_VERSION } from "../packages/engine/src/util.ts";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
const digest = (g) => { const r = g.run(); return { id: g.id, resultDigest: r.resultDigest, runHash: r.runHash }; };

const node = GOLDEN.map(digest);

// the same fixtures and engine, bundled for the browser
const bundle = await build({
  stdin: { contents: `import { GOLDEN } from "./eval/golden/cases.ts"; globalThis.__parity = () => GOLDEN.map((g) => { const r = g.run(); return { id: g.id, resultDigest: r.resultDigest, runHash: r.runHash }; });`, resolveDir: resolve(here, ".."), loader: "ts" },
  bundle: true, format: "iife", platform: "browser", target: "es2022", write: false, logLevel: "silent",
});
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const page = await browser.newPage();
await page.setContent("<!doctype html><html><body></body></html>");
await page.addScriptTag({ content: bundle.outputFiles[0].text });
const chromiumRuns = await page.evaluate(() => globalThis.__parity());
const userAgent = await page.evaluate(() => navigator.userAgent);
await browser.close();

const rows = node.map((n) => { const c = chromiumRuns.find((x) => x.id === n.id); return { id: n.id, node: n.resultDigest, chromium: c?.resultDigest ?? null, same: !!c && c.resultDigest === n.resultDigest && c.runHash === n.runHash }; });
const result = { metric: "parity", fixtures: rows.length, identical: rows.filter((r) => r.same).length, pass: rows.every((r) => r.same), rows };
console.log(`parity: ${result.identical}/${result.fixtures} golden fixtures give identical digests in Node and Chromium`);
if (out) writeFileSync(out, JSON.stringify({ ...result, measuredAt: new Date().toISOString(), engineVersion: ENGINE_VERSION, node: process.version, chromium: userAgent }, null, 2) + "\n");
process.exit(result.pass ? 0 : 1);
