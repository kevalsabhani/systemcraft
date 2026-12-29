// Timings in Node on the engine package: 20 warm-up runs then 200 timed runs for
// each engine measurement, five timed runs for the Architect. Reads the clock itself; the engine never does.
// Timings vary by machine, so they are written to eval/PERF.json (the eval report reads them in) rather than into
// the byte-reproducible REPORT.
//   npm run perf
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runEngine, ENGINE_VERSION, size, runArchitect, generated50, sampleW1, confidence } from "@systemcraft/engine";

const here = dirname(fileURLToPath(import.meta.url));
const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))];
function time(fn: () => void, warm = 20, n = 200) {
  for (let i = 0; i < warm; i++) fn();
  const xs: number[] = [];
  for (let i = 0; i < n; i++) { const t = performance.now(); fn(); xs.push(performance.now() - t); }
  return { runs: n, p50_ms: +q(xs, 0.5).toFixed(2), p95_ms: +q(xs, 0.95).toFixed(2) };
}

const g50 = generated50();
const results: Record<string, unknown> = {
  "engine pass, 50-node design (full, with the reliability pass)": time(() => runEngine(g50)),
  "engine pass, 50-node design (main-thread run in the browser: no reliability pass)": time(() => runEngine(g50, { skipReliability: true })),
  "Sizer (optimise), 50-node design": time(() => size(g50, { mode: "optimise" }), 5, 50),
  "confidence estimate, Sample 1 (runs in a worker)": time(() => confidence(sampleW1()), 2, 20),
};
const arch: number[] = [];
for (let i = 0; i < 5; i++) { const t = performance.now(); await runArchitect(sampleW1()); arch.push(performance.now() - t); }
results["Architect, Sample 1, no LLM (5 runs)"] = { runs: 5, p50_ms: +q(arch, 0.5).toFixed(2), p95_ms: +Math.max(...arch).toFixed(2) };

const out = { measuredAt: new Date().toISOString(), engineVersion: ENGINE_VERSION, node: process.version, cpu: cpus()[0]?.model ?? "unknown", results };
writeFileSync(resolve(here, "PERF.json"), JSON.stringify(out, null, 2) + "\n");
for (const [k, v] of Object.entries(results)) console.log(`${k}: ${JSON.stringify(v)}`);
