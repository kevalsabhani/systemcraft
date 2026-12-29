// Decision robustness under assumption uncertainty (reliability check, not part of the scored eval).
// Real capacities and hit ratios differ from the chart's single figures, so each trial scales every bounded node's
// capacity by a random factor and moves cache hit ratios, then re-asks the engine the questions a user would ask.
// A decision is robust when it comes out the same in most trials. Deterministic: seeded PRNG.
//   npx tsx eval/robustness.ts [trials=200] [spread=0.4]
//   … --check     fail when an answer changed, or holds in fewer trials than eval/robustness.json allows (CI)
//   … --update    write eval/robustness.json from this run; say why in the commit
import { readFileSync, writeFileSync } from "node:fs";
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { ENGINE_VERSION, runEngine, SAMPLES, surge, surgeScenario, evaluateScenario } from "@systemcraft/engine";

const numbers = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const TRIALS = Number(numbers[0] ?? 200);
const SPREAD = Number(numbers[1] ?? 0.4); // capacity factor drawn from [1 − spread, 1 + spread]

function mulberry32(seed: number) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));

function perturb(a: Architecture, rnd: () => number): Architecture {
  const b = clone(a);
  for (const n of b.nodes) {
    n.config.capacityScale = +(1 - SPREAD + 2 * SPREAD * rnd()).toFixed(4);
    if (typeof n.config.cacheHitRatio === "number") n.config.cacheHitRatio = +Math.min(0.99, Math.max(0, n.config.cacheHitRatio + (rnd() - 0.5) * 0.2)).toFixed(4);
  }
  return b;
}
const pct = (xs: number[], p: number) => { const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const money = (v: number) => `$${v.toFixed(2)}`;

type Row = { question: string; baseline: string; agreement: string; spread: string };
const rows: Row[] = [];

for (const s of SAMPLES) {
  const a0 = s.build();
  const base = runEngine(a0);
  if (base.verdict === "INVALID") continue;
  const rnd = mulberry32(42);
  const verdicts: string[] = [];
  const fixSurvives: boolean[] = [];
  const fixCost: number[] = [];
  const fixSets: string[] = [];
  // "3× surge" here means three times today's peak (the spec's surge button sets the peak to 3× normal traffic,
  // which on a design that already peaks higher is not an increase)
  const k = Math.min(1000, 3 * (a0.workload.peakMultiplier ?? 1));
  const surge3 = surgeScenario(a0, k);
  const baseSet = resizedSet(a0, surge3.scaled.architecture);
  for (let i = 0; i < TRIALS; i++) {
    const a = perturb(a0, rnd);
    verdicts.push(runEngine(a, { skipReliability: true, skipDigest: true }).verdict);
    const sc = surgeScenario(a, k);
    fixSurvives.push(sc.survives);
    if (sc.survives && sc.scaled.result.monthlyCost.value !== null) fixCost.push(sc.scaled.result.monthlyCost.value);
    fixSets.push(resizedSet(a, sc.scaled.architecture));
  }
  const same = (xs: unknown[], v: unknown) => `${((100 * xs.filter((x) => x === v).length) / xs.length).toFixed(0)}%`;
  const tight = Math.max(...base.nodes.filter((n) => n.utilisationSync?.value != null).map((n) => n.utilisationSync!.value!));
  rows.push({ question: `${s.id}: verdict at its own workload`, baseline: `${base.verdict} (busiest direct load ${tight.toFixed(0)}%)`, agreement: same(verdicts, base.verdict), spread: `${["FEASIBLE", "INFEASIBLE"].map((v) => `${v} ${same(verdicts, v)}`).join(", ")}` });
  rows.push({ question: `${s.id}: resizing alone survives 3× today's peak (${k}× normal)`, baseline: String(surge3.survives), agreement: same(fixSurvives, surge3.survives), spread: fixCost.length ? `fixed cost p10 ${money(pct(fixCost, 0.1))} · p50 ${money(pct(fixCost, 0.5))} · p90 ${money(pct(fixCost, 0.9))} (point estimate ${money(surge3.scaled.result.monthlyCost.value ?? 0)})` : "–" });
  rows.push({ question: `${s.id}: the same components need resizing at ${k}×`, baseline: baseSet || "none", agreement: same(fixSets, baseSet), spread: topSets(fixSets) });
}

// W1 at 3×: keep relational (resized) or swap to NoSQL? The cheaper feasible option is the recommendation.
{
  const a0 = SAMPLES.find((s) => s.id === "w1")?.build() ?? SAMPLES[0].build();
  const decide = (a: Architecture) => {
    const keep = surgeScenario(a, 3).scaled.result;
    const swap = evaluateScenario(surge(a, 3), { id: "swap", label: "swap", mutations: [{ kind: "swap_type", node: "db1", toType: "nosql_db" }], sizing: "optimise" }).result;
    return pick(keep, swap);
  };
  const base = decide(a0);
  const rnd = mulberry32(7);
  const out: string[] = [];
  for (let i = 0; i < TRIALS; i++) out.push(decide(perturb(a0, rnd)));
  rows.push({ question: "w1 at 3×: keep the relational DB or move to NoSQL", baseline: base, agreement: `${((100 * out.filter((x) => x === base).length) / out.length).toFixed(0)}%`, spread: topSets(out) });
}

function pick(keep: EngineResult, swap: EngineResult): string {
  const ok = (r: EngineResult) => r.verdict === "FEASIBLE" && r.monthlyCost.value !== null;
  if (ok(keep) && ok(swap)) return keep.monthlyCost.value! <= swap.monthlyCost.value! ? "keep relational" : "NoSQL";
  return ok(keep) ? "keep relational" : ok(swap) ? "NoSQL" : "neither passes";
}
function resizedSet(before: Architecture, after: Architecture): string {
  const b = new Map(before.nodes.map((n) => [n.id, `${n.tier.instanceSize}×${n.tier.replicas}`]));
  return after.nodes.filter((n) => b.get(n.id) !== `${n.tier.instanceSize}×${n.tier.replicas}`).map((n) => n.id).sort().join("+");
}
function topSets(xs: string[]): string {
  const m = new Map<string, number>(); for (const x of xs) m.set(x || "none", (m.get(x || "none") ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${((100 * v) / xs.length).toFixed(0)}%`).join(", ");
}

console.log(`Decision robustness: ${TRIALS} trials, each bounded node's capacity × U[${1 - SPREAD}, ${1 + SPREAD}], cache hit ratio ± 0.10\n`);
console.log("| Question | Baseline answer | Same answer in | Distribution |\n|---|---|---|---|");
for (const r of rows) console.log(`| ${r.question} | ${r.baseline} | ${r.agreement} | ${r.spread} |`);

// Pass mark. The trials are seeded, so an unchanged engine gives exactly the recorded figures; the margin leaves room
// for a change that moves a few trials near a limit, not for one that changes what users are told.
const MARGIN = 5;
const FILE = new URL("./robustness.json", import.meta.url);
const key = `trials=${TRIALS} spread=${SPREAD}`;
if (process.argv.includes("--update")) {
  writeFileSync(FILE, JSON.stringify({ key, engineVersion: ENGINE_VERSION, rows: rows.map((r) => ({ question: r.question, answer: r.baseline, agreementPct: parseInt(r.agreement, 10) })) }, null, 2) + "\n");
  console.log("\nWrote eval/robustness.json");
}
if (process.argv.includes("--check")) {
  const want = JSON.parse(readFileSync(FILE, "utf8")) as { key: string; rows: { question: string; answer: string; agreementPct: number }[] };
  const bad: string[] = [];
  if (want.key !== key) bad.push(`eval/robustness.json was recorded with ${want.key}, and this run used ${key}`);
  for (const w of want.rows) {
    const r = rows.find((x) => x.question === w.question);
    if (!r) bad.push(`"${w.question}" is no longer asked`);
    else if (r.baseline !== w.answer) bad.push(`"${w.question}": the answer was "${w.answer}" and is now "${r.baseline}"`);
    else if (parseInt(r.agreement, 10) < w.agreementPct - MARGIN) bad.push(`"${w.question}": held in ${w.agreementPct}% of trials and now in ${r.agreement}`);
  }
  for (const r of rows) if (!want.rows.some((w) => w.question === r.question)) bad.push(`"${r.question}" has no recorded result`);
  console.log(bad.length ? `\nFAIL\n- ${bad.join("\n- ")}` : `\nPASS: every answer is the recorded one, in at least as many trials (margin ${MARGIN} points)`);
  if (bad.length) process.exit(1);
}
