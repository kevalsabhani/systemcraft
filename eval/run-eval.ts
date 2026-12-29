// Eval report, generated from engine runs and the gate, not written by hand. Writes eval/REPORT.md and eval/REPORT.json.
// Usage: npm run eval
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import fc from "fast-check";
import type { Architecture, ArchNode, ArchEdge } from "@systemcraft/shared";
import { compareAzure, runEngine, designsTried, runArchitect, clone, SAMPLES, ENGINE_VERSION, modelVersion, sampleW1, sampleSaas, sampleDataPipeline, flashSale, size, planBudget, reviewDesign, computeRunHash, confidence, templateDraft } from "@systemcraft/engine";
import { BASE_PRICE_BOOK, CAPACITY_MODEL_VERSION, REGISTRY, parsePriceChart } from "@systemcraft/knowledge";
import { untraced } from "./untraced";
import { PROMPT_VERSION, checkGate, GROUNDING_FIXTURES, gateExample, advisor } from "@systemcraft/orchestrator";
import { GOLDEN } from "./golden/cases";
import { checkGolden } from "./golden/check";
import { ARCH_CASES } from "./architect-cases";
import { EXTRA } from "./golden/extra";
import { furtherSearch } from "./architect-best";
import { meaningReplies } from "./meaning-replies";

const here = dirname(fileURLToPath(import.meta.url));
const code = (t: string) => "`" + t + "`";
const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

// ---------- the prices are the chart's own ----------
const chart = parsePriceChart(readFileSync(resolve(here, "../reference/aws-component-price-chart.csv"), "utf8"));
const wrongPrices = chart.rows.filter((r) => JSON.stringify(r) !== JSON.stringify(BASE_PRICE_BOOK.rows.find((x) => x.id === r.id))).map((r) => r.id);
const pricesMatch = wrongPrices.length === 0 && chart.rows.length === BASE_PRICE_BOOK.rows.length;

// ---------- golden fixtures ----------
const golden = GOLDEN.map((g) => {
  const r = g.run();
  const fails = checkGolden(g, r);
  return { id: g.id, title: g.title, source: g.source, verdict: r.verdict, totalCost: r.monthlyCost.value, worst: r.latency.mean.value ?? r.latency.mean.state, resultDigest: r.resultDigest, pass: fails.length === 0, fails };
});

const extra = EXTRA.map((g) => {
  const r = g.run(), fails = checkGolden(g, r);
  return { id: g.id, title: g.title, source: g.source, verdict: r.verdict, totalCost: r.monthlyCost.value, worst: r.latency.mean.value ?? r.latency.mean.state, pass: fails.length === 0, fails };
});

// ---------- how sure: the simulated share against the exact probability ----------
const alone = clone(sampleW1());
alone.nodes = alone.nodes.filter((n) => n.id === "api1"); alone.edges = []; alone.nodes[0].tier.replicas = 1; alone.workload.rps = 225;
const sureRows = ([
  // 90% full, limit 95%: the capacity factor f, even over 0.8 to 1.2, must be at least 0.9 / 0.95
  ["One service at 90% of its capacity", alone, (1.2 - 0.9 / 0.95) / 0.4],
  // the API passes when f ≥ 0.8 / 0.95; the database, on its own f, gets 200 writes and 1,000 × 0.8 × (0.15 to 0.35) reads,
  // so 320 to 480 a second, and carries 475 × f: certain from f = 480 / 475, and (475 f − 320) / 160 below it
  ["Sample 1: the API and the database, with the cache's hit ratio moving too", sampleW1(), ((1.2 - 0.8 / 0.95) / 0.4) * (((1.2 - 480 / 475) + ((480 / 475 - 0.8) * ((475 * 0.8 - 320) / 160 + 1)) / 2) / 0.4)],
] as [string, Architecture, number][]).map(([what, a, p]) => { const got = confidence(a)!.passPct, exact = 100 * p; return { what, exact: exact.toFixed(1), got: got.toFixed(1), ok: Math.abs(got - exact) <= 3 }; });

// ---------- reading a requirement: what each text states, written down by a person ----------
const READ_CASES: [string, Record<string, number>][] = [
  ["Flash-sale checkout: 2,000 requests per second normally, 10x peaks, $3,000 a month budget.", { rps: 2000, peakMultiplier: 10, budget: 3000 }],
  ["A news site with 500 rps, 95% reads and 20 KB pages. Answers within 200 ms.", { rps: 500, readPct: 95, payloadKb: 20, maxLatencyMs: 200 }],
  ["Sensor data: 5,000 writes per second, no reads, budget of $900 per month", { rps: 5000, readPct: 0, budget: 900 }],
  ["Ticket sales, 300 requests a second and five times that at peak, under $1.2k monthly", { rps: 300, peakMultiplier: 5, budget: 1200 }],
  ["We want something fast and cheap for our shop.", {}],
];
const readRows = READ_CASES.map(([text, want]) => {
  const got = Object.fromEntries(templateDraft(text).form.stated.map((s) => [s.field, s.value]));
  const show = (o: Record<string, unknown>) => Object.keys(o).sort().map((k) => `${k} ${o[k]}`).join(", ") || "nothing";
  return { text, want: show(want), got: show(got), ok: show(want) === show(got) };
});

// ---------- properties (fuzzed designs) ----------
const CORE = REGISTRY.filter((t) => t.core);
const arb = fc.record({
  n: fc.integer({ min: 2, max: 8 }), seed: fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 60, maxLength: 60 }),
  rps: fc.integer({ min: 0, max: 100_000 }), m: fc.integer({ min: 1, max: 20 }), kb: fc.integer({ min: 1, max: 1000 }),
}).map(({ n, seed, rps, m, kb }): Architecture => {
  const nodes: ArchNode[] = Array.from({ length: n }, (_, i) => {
    const t = i === 0 ? REGISTRY.find((x) => x.id === "load_balancer")! : CORE[seed[i] % CORE.length];
    return { id: `n${i}`, type: t.id, tier: { instanceSize: t.tiers[seed[10 + i] % t.tiers.length], replicas: 1 + (seed[20 + i] % Math.min(6, t.maxReplicas)) }, config: { cacheHitRatio: (seed[30 + i] % 101) / 100, storageGb: 50 } };
  });
  const edges: ArchEdge[] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (i === 0 && j === 1 || seed[(i * 7 + j) % 60] % 3 === 0)
    edges.push({ from: `n${i}`, to: `n${j}`, mode: seed[(i + j) % 60] % 4 === 0 ? "async" : "sync", traffic: (["read", "write", "both"] as const)[seed[(i * j + 3) % 60] % 3], ratio: (1 + (seed[(i * 3 + j) % 60] % 50)) / 10 });
  return { id: "fuzz", profile: "standard", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION, nodes, edges,
    workload: { rps, readRatio: (seed[59] % 101) / 100, avgPayloadKB: kb, peakMultiplier: m, includeTransferOut: seed[58] % 2 === 0 }, constraints: { budgetMonthlyUSD: 5000, maxLatencyMs: 500 } };
});
let fuzzRuns = 0;
const propFailures: string[] = [];
try {
  fc.assert(fc.property(arb, (a) => {
    fuzzRuns++;
    const r = runEngine(a, { skipReliability: true });
    const again = runEngine(clone(a), { skipReliability: true });
    const shuffled = clone(a); shuffled.nodes.reverse(); shuffled.edges.reverse();
    const s = runEngine(shuffled, { skipReliability: true });
    const finite = Object.values(r.figures).every((f) => f.value === null || Number.isFinite(f.value));
    const ok = r.verdict !== "INVALID" && finite && r.selfChecks.costsSum && again.resultDigest === r.resultDigest && s.resultDigest === r.resultDigest && computeRunHash(JSON.parse(JSON.stringify(a))) === r.runHash;
    if (!ok) propFailures.push(r.runId);
    return ok;
  }), { numRuns: 2000, seed: 20261217 });
} catch (e) { propFailures.push((e as Error).message.split("\n")[0]); }

// ---------- Sizer against an exhaustive search (micro-catalogue) ----------
const micro = { maxTiers: 2, maxReplicas: 4 };
const sizerRows: { case: string; free: number | null; claim: string; sizer: number | null; exhaustive: number | null; agrees: boolean }[] = [];
// W1's own layout, and two whose cheapest sizes the Sizer's first, step-by-step pass misses: only its exact search finds them
const chain = (): Architecture => ({ ...sampleW1(), nodes: ([["edge", "load_balancer", "lb.small"], ["web", "compute", "compute.small"], ["api", "compute", "compute.small"], ["db", "relational_db", "sql.small"]] as const).map(([id, type, instanceSize]) => ({ id, type, label: id, tier: { instanceSize, replicas: 1 }, config: type === "relational_db" ? { storageGb: 100 } : {}, position: { x: 0, y: 0 } })),
  edges: [["edge", "web"], ["web", "api"], ["api", "db"]].map(([from, to]) => ({ from, to, mode: "sync", traffic: "both", ratio: 1 })), workload: { rps: 0, readRatio: 0.8, avgPayloadKB: 4, peakMultiplier: 1 } }) as Architecture;
const branch = (): Architecture => ({ ...sampleW1(), nodes: ([["app", "compute", "compute.small", {}], ["cache", "memory_cache", "cache.small", { cacheHitRatio: 0.7 }], ["db", "relational_db", "sql.small", { storageGb: 100 }], ["jobs", "compute", "compute.small", {}]] as const).map(([id, type, instanceSize, config]) => ({ id, type, label: id, tier: { instanceSize, replicas: 1 }, config, position: { x: 0, y: 0 } })),
  edges: ([["app", "cache", "read", 1], ["cache", "db", "read", 1], ["app", "db", "write", 1], ["app", "jobs", "both", 0.3]] as const).map(([from, to, traffic, ratio]) => ({ from, to, mode: "sync", traffic, ratio })), workload: { rps: 0, readRatio: 0.8, avgPayloadKB: 4, peakMultiplier: 1 } }) as Architecture;
const SIZED: [name: string, make: () => Architecture, rps: number, lat: number | null, peak?: number][] = [
  ...([[400, null], [600, 150], [800, 120], [300, 60], [700, 400], [900, null], [800, 60], [800, 50], [500, 40]] as [number, number | null][]).map(([rps, lat]) => ["W1", sampleW1, rps, lat] as [string, () => Architecture, number, number | null]),
  ["Two services in a row", chain, 300, 70], ["Two services in a row", chain, 200, 80, 3], ["A cache and a side job", branch, 700, 100], ["A cache and a side job", branch, 900, 80],
];
for (const [name, make, rps, lat, peak] of SIZED) {
  const a = make(); a.workload.rps = rps; a.constraints.maxLatencyMs = lat; a.constraints.budgetMonthlyUSD = null; if (peak) a.workload.peakMultiplier = peak;
  const s = size(a, { mode: "optimise", enforceLatency: true, micro });
  const tiersOf: Record<string, string[]> = { load_balancer: ["lb.small", "lb.medium"], compute: ["compute.small", "compute.medium"], memory_cache: ["cache.small", "cache.medium"], relational_db: ["sql.small", "sql.medium"] };
  const opts = a.nodes.map((n) => tiersOf[n.type].flatMap((t) => [1, 2, 3, 4].map((k) => [t, k] as const)));
  let best: number | null = null;
  for (let c = 0; c < 8 ** 4; c++) {
    const b = clone(a);
    let rem = c;
    b.nodes.forEach((n, i) => { const o = opts[i][rem % 8]; rem = Math.floor(rem / 8); n.tier = { instanceSize: o[0], replicas: o[1] }; });
    const r = runEngine(b, { skipReliability: true, skipDigest: true });
    if (r.verdict === "FEASIBLE" && (best === null || (r.monthlyCost.value as number) < best)) best = r.monthlyCost.value as number;
  }
  // whatever the Sizer claims, its cost is held against the cheapest of all combinations
  const agrees = s.claim === "proven_infeasible" ? best === null : s.cost !== null && s.cost === best;
  // the same case with no limit shows whether the limit decides the sizes
  const free = size({ ...a, constraints: { ...a.constraints, maxLatencyMs: null } }, { mode: "optimise", micro }).cost;
  sizerRows.push({ free, case: `${name} at ${rps} RPS${peak ? `, ${peak}× peaks` : ""}, latency limit ${lat ?? "none"}`, claim: s.claim, sizer: s.cost, exhaustive: best, agrees });
}

// ---------- grounding ----------
const { gate, arch: exampleArch } = gateExample();
const fixtureResults = GROUNDING_FIXTURES.map((fx) => { const r = checkGate(fx.prose, gate, exampleArch); return { id: fx.id, title: fx.title, expected: fx.expected, got: r.ok ? "pass" : "block", correct: (r.ok ? "pass" : "block") === fx.expected, blocked: r.violations.map((v) => `${v.rule}: ${v.token}`) }; });
const traces = { kind: "memory" as const, async append() {}, async recent() { return []; }, async byAiRun() { return []; } };
const QUESTIONS: { sample: string; q: string; compares: boolean; expect?: RegExp }[] = [
  { sample: "w1", q: "Should we move the database to NoSQL for a 3× surge?", compares: true, expect: /^Keep/ },
  { sample: "w1", q: "Would a read replica help at a 3× surge?", compares: true, expect: /^Keep/ },
  { sample: "w1", q: "Should the writes go through a queue for a 5× surge?", compares: true, expect: /^Send the writes .* through a queue, as a Message Broker/ },
  { sample: "w1", q: "Is this design OK?", compares: false },
  { sample: "pipeline", q: "Is this design OK?", compares: false },
  { sample: "pipeline", q: "What happens at a 6× surge?", compares: true, expect: /^Keep/ }, // its own peak is 5×
  { sample: "pipeline", q: "Should we move the warehouse to NoSQL?", compares: true, expect: /^The current design/ },
  { sample: "pipeline", q: "Where is the bottleneck?", compares: false },
  { sample: "saas", q: "Is this design OK?", compares: false },
  { sample: "saas", q: "Should the tenant database move to NoSQL for a 3× surge?", compares: true, expect: /^The (?:current design|same parts)/ }, // its own peak is 3×
  { sample: "saas", q: "Would a read replica help at a 5× surge?", compares: true, expect: /^Keep/ },
  { sample: "saas", q: "Should the writes go through a queue for a 10× surge?", compares: true, expect: /^Send the writes .* through a queue/ },
];
const battery: { right: boolean; sample: string; question: string; label: string; grounded: boolean; report: boolean; recommended: string | null; untraced: number }[] = [];
for (const item of QUESTIONS) {
  const a = SAMPLES.find((s) => s.id === item.sample)!.build();
  const r = await advisor({ session: "eval-session", traces }, a, item.q);
  const texts = Object.values(r.tokens).map((t) => t.text);
  // the right advice: the cheapest of the options that pass, by the engine's own figures; and the one a person worked out
  const byAlias = new Map(r.runs.map((x) => [x.alias, x])), passing = (r.report?.options ?? []).map((o) => byAlias.get(o)!).filter((x) => x.verdict === "FEASIBLE");
  const cheapest = passing.length ? Math.min(...passing.map((x) => x.totalCost ?? Infinity)) : null;
  const chosen = r.report?.recommended ? byAlias.get(r.report.recommended)! : null;
  const right = !r.report || ((cheapest === null ? chosen === null || chosen.verdict !== "FEASIBLE" : chosen?.totalCost === cheapest) && (!item.expect || item.expect.test(r.report.recommended ? r.report.labels[r.report.recommended] : "none")));
  battery.push({ right, sample: item.sample, question: item.q, label: r.label, grounded: r.grounding.ok, report: !!r.report, recommended: r.report?.recommended ? r.report.labels[r.report.recommended] : null, untraced: untraced(r.rendered, texts, a).length });
}

// ---------- Architect evaluation ----------
const archRows = [];
for (const c of ARCH_CASES) {
  const r = await runArchitect(c.build(), { constraints: c.constraints });
  // The returned design passes every check, or the run says INFEASIBLE with its limiting component and figure
  const holds = r.verdict === "FEASIBLE"
    ? !!r.best && (() => { const re = runEngine(r.best!); return re.verdict === "FEASIBLE" && re.checks.every((x) => x.passed || x.state === "NOT_APPLICABLE"); })()
    : !!r.limiting && !!r.limiting.figure;
  const further = furtherSearch(c), cost = r.verdict === "FEASIBLE" ? r.bestResult?.monthlyCost.value ?? null : null;
  const asGood = further.cost === null ? cost === null : cost !== null && cost <= further.cost + 0.005;
  const expected = c.expect[0] === r.verdict && Math.abs((r.bestResult?.monthlyCost.value ?? 0) - c.expect[1]) < 0.005;
  archRows.push({ expected, id: c.id, further: further.cost, furtherDesigns: further.designs, asGood, verdict: r.verdict, proof: r.proof, stoppedBy: r.stoppedBy, candidates: designsTried(r.ledger), oneChange: r.candidatesChecked, evaluations: r.evaluations, holds, baseline: r.baseline.result?.monthlyCost.value ?? null, best: r.bestResult?.monthlyCost.value ?? null,
    changes: r.changes.join("; ") || "none", limiting: r.limiting ? `${r.limiting.check}: ${r.limiting.figure}${r.limiting.component ? ` at ${r.limiting.component}` : ""}` : "" });
}
const rep1 = await runArchitect(flashSale()), rep2 = await runArchitect(flashSale());
const reproducible = JSON.stringify(rep1.ledger) === JSON.stringify(rep2.ledger);

// ---------- review and budget ----------
const otherRows: { case: string; result: string; ok: boolean }[] = [];
// two figures outside the main total, against sums worked by hand
{
  const azure = compareAzure(sampleW1())!, line = (id: string) => azure.lines.find((l) => l.id === id)?.azure ?? 0;
  // five containers of 1 vCPU ($0.0405 an hour) and 2 GB ($0.00445 each) for 730 hours; 4,204.8 GB sent out at $0.087
  otherRows.push({ case: "W1 on Azure: its API and the data sent out, by hand $180.31 and $365.82", result: `${money(line("api1.instances"))} and ${money(line("system.data_out"))}`, ok: Math.abs(line("api1.instances") - 180.31) < 0.006 && Math.abs(line("system.data_out") - 365.82) < 0.006 });
}
// (the third sample costs $776.52 as it is laid out, and fits $500 only when parts may be swapped)
for (const [id, budget, allowSwaps] of [["w1", 400, false], ["pipeline", 800, false], ["saas", 900, false], ["saas", 500, true]] as const) {
  const asked = `${id}, $${budget} a month${allowSwaps ? ", parts may be swapped" : ""}`;
  const plan = await planBudget(SAMPLES.find((s) => s.id === id)!.build(), budget, { allowSwaps });
  const fitting = plan.levels.filter((l) => l.architecture && l.fits === "yes");
  if (!fitting.length) otherRows.push({ case: asked, result: "no level fits", ok: false });
  for (const l of fitting) {
    const again = runEngine(l.architecture!), cost = again.monthlyCost.value ?? Infinity;
    // minutes a month without service: what is missing of full availability, of a month of 43,800 minutes
    const down = Math.round((1 - (again.reliability.availability.value ?? 0)) * 438_000) / 10;
    otherRows.push({ case: `${asked}, level "${l.id}"`, result: `${again.verdict} at ${money(cost)}, ${l.downMinutes} minutes down a month`, ok: again.verdict === "FEASIBLE" && cost <= budget && l.downMinutes !== null && Math.abs(l.downMinutes - down) < 0.11 });
  }
}
for (const [cpu, area] of [[85, "performance"], [6, "cost"]] as const) {
  const found = reviewDesign(sampleW1(), { api1: { cpu: { avg: cpu, p99: cpu, max: cpu } } }).findings.filter((f) => f.nodeIds.includes("api1"));
  otherRows.push({ case: `Review of W1 with its API measured at ${cpu}% CPU finds a ${area} problem there`, result: [...new Set(found.map((f) => f.area))].join(", ") || "nothing", ok: found.some((f) => f.area === area) });
}

// ---------- write ----------
const xPass = extra.filter((g) => g.pass).length;
const gPass = golden.filter((g) => g.pass).length;
const replies = meaningReplies(), repliesOk = replies.filter((r) => r.got === r.expected).length;
const fxCorrect = fixtureResults.filter((f) => f.correct).length;
const report = {
  generatedFor: { engineVersion: ENGINE_VERSION, modelVersion: modelVersion(), priceBook: BASE_PRICE_BOOK.version, capacityModel: CAPACITY_MODEL_VERSION, llm: "off (template and deterministic proposer)" },
  engine: { golden, goldenPassRate: gPass / golden.length, beyondSamples: extra, propertyRuns: fuzzRuns, propertyFailures: propFailures, sizer: sizerRows },
  grounding: { fixtures: fixtureResults, fixtureAccuracy: fxCorrect / fixtureResults.length, advisor: battery },
  architect: { rows: archRows, reproducible },
  reviewAndBudget: otherRows,
};
writeFileSync(resolve(here, "REPORT.json"), JSON.stringify(report, null, 2) + "\n");

const md: string[] = [];
md.push(`# SystemCraft eval report`, ``, `Engine \`${ENGINE_VERSION}\`, model version \`${modelVersion()}\`, price book \`${BASE_PRICE_BOOK.version}\` (the base price chart, ${BASE_PRICE_BOOK.rows.length} rows; ${pricesMatch ? "each one equal to its row in the chart's file, compared again by this run" : `**${wrongPrices.length} rows differ from the chart's file**`}), capacity model \`${CAPACITY_MODEL_VERSION}\`. Generated by \`npm run eval\` without an LLM key: Advisor rows are template answers and the Architect uses the deterministic proposer. Every figure comes from the engine or the gate.`, ``);
// what is gated, in one table: every row fails the command when its target is missed
const n = (k: number, of: number) => `${k} of ${of}`;
const untracedAll = battery.reduce((s, b) => s + b.untraced, 0), badProps = propFailures.length;
md.push(`## Summary`, ``, `Every row is a gate: ${code("npm run eval")} exits with an error when a target is missed. Sections 7 and 8 list what other commands measure; when one of those has recorded a failure, this command fails too.`, ``, `| What | Target | Result | Met |`, `|---|---|---|---|`,
  ...([
    ["Prices equal to the base price chart, row by row", "all", n(chart.rows.length - wrongPrices.length, chart.rows.length), pricesMatch],
    ["Golden cases, to the cent (§1)", "all", n(gPass, golden.length), gPass === golden.length],
    ["Cases beyond the chart and the samples (§1)", "all", n(xPass, extra.length), xPass === extra.length],
    ["Share of variations that pass, within 3 points of the exact probability (§1)", "all", n(sureRows.filter((r) => r.ok).length, sureRows.length), sureRows.every((r) => r.ok)],
    ["Requirements read exactly as a person reads them (§5)", "all", n(readRows.filter((r) => r.ok).length, readRows.length), readRows.every((r) => r.ok)],
    ["Random designs that break a model property (§2)", "0", `${badProps} of ${fuzzRuns.toLocaleString("en-US")}`, badProps === 0],
    ["Sizer equals the exhaustive minimum (§3)", "all", n(sizerRows.filter((r) => r.agrees).length, sizerRows.length), sizerRows.every((r) => r.agrees)],
    ["Gate test replies classified correctly (§4)", "all", n(fxCorrect, fixtureResults.length), fxCorrect === fixtureResults.length],
    ["Replies with real figures used wrongly, classified correctly (§4)", "all", n(repliesOk, replies.length), repliesOk === replies.length],
    ["Advisor answers grounded (§4)", "all", n(battery.filter((b) => b.grounded).length, battery.length), battery.every((b) => b.grounded)],
    ["Numbers in Advisor answers with no engine figure behind them (§4)", "0", String(untracedAll), untracedAll === 0],
    ["Advisor recommends the right option (§4)", "all", n(battery.filter((b) => b.report && b.right).length, battery.filter((b) => b.report).length), battery.every((b) => b.right)],
    ["Architect's design passes when re-run, or names what stops it (§5)", "all", n(archRows.filter((r) => r.holds).length, archRows.length), archRows.every((r) => r.holds)],
    ["Architect's verdict and cost are the ones written down (§5)", "all", n(archRows.filter((r) => r.expected).length, archRows.length), archRows.every((r) => r.expected)],
    ["Architect is no dearer than a further search (§5)", "all", n(archRows.filter((r) => r.asGood).length, archRows.length), archRows.every((r) => r.asGood)],
    ["Two Architect runs give the same ledger (§5)", "yes", reproducible ? "yes" : "no", reproducible],
    ["Budget plans and reviews hold when re-run (§6)", "all", n(otherRows.filter((o) => o.ok).length, otherRows.length), otherRows.every((o) => o.ok)],
  ] as [string, string, string, boolean][]).map(([what, target, got, ok]) => `| ${what} | ${target} | ${got} | ${ok ? "yes" : "**NO**"} |`), ``);
md.push(`## 1. Engine accuracy`, ``, `The expected values of fixtures F1 to F12 were worked by hand from the chart, not by this engine. V-cases are extensions and edge cases, checked by hand. Money is compared to the cent and every other figure at its stored scale (two decimals).`, ``);
md.push(`**Golden pass rate: ${gPass}/${golden.length}.**`, ``, `| Case | Source | Verdict | Total cost | Worst path | Result |`, `|---|---|---|---|---|---|`);
for (const g of golden) md.push(`| ${g.id}: ${g.title} | ${g.source} | ${g.verdict} | ${money(g.totalCost)} | ${typeof g.worst === "number" ? `${g.worst.toFixed(2)} ms` : g.worst} | ${g.pass ? "pass" : "FAIL: " + g.fails.join("; ")} |`);
md.push(``, `**Beyond the chart and the samples: ${xPass}/${extra.length}.** Charges by use, billing units, the production profile's charges and limits, and the latency percentiles, each worked out by hand in ${code("eval/golden/extra.ts")}. They do not cover every charge of the production and advanced profiles.`, ``, `| Case | Source | Verdict | Total cost | Worst-path latency | Result |`, `|---|---|---|---|---|---|`);
for (const g of extra) md.push(`| ${g.id}: ${g.title} | ${g.source} | ${g.verdict} | ${money(g.totalCost)} | ${typeof g.worst === "number" ? `${g.worst.toFixed(2)} ms` : g.worst} | ${g.pass ? "pass" : "FAIL: " + g.fails.join("; ")} |`);
md.push(``, `**How sure ("≈75% likely" on screen).** The share of 200 variations that pass, against the probability worked out exactly from the same assumptions (every capacity even over ±20%, every hit ratio over ±0.1).`, ``, `| Design | Exact | Simulated | Within 3 points |`, `|---|---|---|---|`, ...sureRows.map((r) => `| ${r.what} | ${r.exact}% | ${r.got}% | ${r.ok ? "yes" : "NO"} |`));
md.push(``, `## 2. Model properties`, ``, `${fuzzRuns} random valid designs (fast-check, seed 20261217): no figure infinite or not-a-number, node costs sum exactly to the total, the same input and a shuffled input give the same result digest, and a JSON round trip keeps the run hash. **${propFailures.length} failures.** The 15 properties also run as unit tests (200 runs each).`, ``);
md.push(`## 3. Sizer against an exhaustive search`, ``, `Micro-catalogue: two tiers per type and up to four replicas, so every one of the 4,096 combinations is run through the engine. The last four cases are layouts whose cheapest sizes a step-by-step search misses, so they fail when the Sizer's exact search is taken out.`, ``, `| Case | Sizer claim | Sizer | Exhaustive minimum | Agrees | The latency limit decides the sizes |`, `|---|---|---|---|---|---|`);
for (const r of sizerRows) md.push(`| ${r.case} | ${r.claim} | ${money(r.sizer)} | ${money(r.exhaustive)} | ${r.agrees ? "yes" : "NO"} | ${r.free !== r.sizer ? `yes: ${money(r.free)} without it` : "no"} |`);
md.push(``, `## 4. AI grounding`, ``, `Test replies, written to try to get past the gate (they are not a model's own). **Classified correctly: ${fxCorrect}/${fixtureResults.length}.** Hallucinations blocked: ${fixtureResults.filter((f) => f.expected === "block" && f.got === "block").length}/${fixtureResults.filter((f) => f.expected === "block").length}.`, ``, `| Fixture | Expected | Gate | Blocked |`, `|---|---|---|---|`);
for (const f of fixtureResults) md.push(`| ${f.title} | ${f.expected} | ${f.got} | ${f.blocked.map((t) => `\`${t}\``).join(" ") || "—"} |`);
md.push(``, `**Real figures, used wrongly.** ${replies.length} more replies hold only real figures; ${replies.filter((r) => r.expected === "block").length} of them say something false with one (${code("eval/meaning-replies.ts")}: "NoSQL would push the bill to" the other option's total, a response time called a cost). **Classified correctly: ${repliesOk}/${replies.length}.** These rules are patterns, so a wording that nobody wrote down can still pass.`);
md.push(``, `**Advisor, 12 questions (template mode).** "Right option" means that the recommended option is the cheapest one that passes, by the engine's figures, and the one written down beforehand for that question. Untraced numerals are counted by an extractor that shares no code with the gate.`, ``, `| Sample | Question | Label | Grounded | Report | Recommended | Right option | Untraced numerals |`, `|---|---|---|---|---|---|---|---|`);
for (const b of battery) md.push(`| ${b.sample} | ${b.question} | ${b.label} | ${b.grounded ? "yes" : "no"} | ${b.report ? "yes" : "no"} | ${b.recommended ?? "—"} | ${b.report ? (b.right ? "yes" : "NO") : "—"} | ${b.untraced} |`);
md.push(``, `Live-model answers go through the same gate, with one corrective retry and a template answer after a second rejection. This run had no key, so the rows above are template answers.`, ``);
md.push(`## 5. Architect (deterministic proposer)`, ``, `Candidate 0 is the base design sized by the Sizer; the best is the cheapest feasible candidate found. Two runs of the flash-sale case give ${reproducible ? "identical" : "DIFFERENT"} ledgers. Effort is the designs tried, one change at a time and in combination, and the engine evaluations the Sizer made for them. The returned design passes every check when re-run through the engine, or the run reports INFEASIBLE with its limiting figure. **Holds when re-run: ${archRows.filter((r) => r.holds).length}/${archRows.length}.** The last two columns compare the best design with a further search: every sequence of up to two changes, then a third change on the 20 cheapest. **No dearer than that search: ${archRows.filter((r) => r.asGood).length}/${archRows.length}.** "As written down" is whether the verdict and the cost are the ones set for the case beforehand.`, ``, `| Case | Verdict | Proof | Stopped by | Designs tried | Engine evaluations | Candidate 0 | Best | Changes / limiting figure | M11 | Further search (designs) | No dearer | As written down |`, `|---|---|---|---|---|---|---|---|---|---|---|---|---|`);
for (const r of archRows) md.push(`| ${r.id} | ${r.verdict} | ${r.proof} | ${r.stoppedBy} | ${r.candidates} | ${r.evaluations.toLocaleString("en-US")} | ${money(r.baseline)} | ${money(r.best)} | ${r.verdict === "FEASIBLE" ? r.changes : r.limiting} | ${r.holds ? "yes" : "NO"} | ${r.further === null ? "none passes" : money(r.further)} (${r.furtherDesigns}) | ${r.asGood ? "yes" : "NO"} | ${r.expected ? "yes" : "NO"} |`);

md.push(``, `**Reading a requirement (without a model).** The numbers a draft takes from the text, against the ones a person wrote down for it. A number that is not stated must not appear.`, ``, `| Requirement | Written down | Read | Same |`, `|---|---|---|---|`, ...readRows.map((r) => `| ${r.text} | ${r.want} | ${r.got} | ${r.ok ? "yes" : "NO"} |`));

// ---------- measurements made outside this report (read from their files, so it stays byte-reproducible) ----------
const readJson = (f: string) => { const p = resolve(here, f); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; };
md.push(``, `## 6. System review and budget planning`, ``, `Each plan that fits its budget is run through the engine again: it must pass every check there and cost no more than the budget.`, ``, `| Case | Result | Holds |`, `|---|---|---|`);
for (const o of otherRows) md.push(`| ${o.case} | ${o.result} | ${o.ok ? "yes" : "NO"} |`);
const robust = readJson("robustness.json") as { engineVersion?: string; rows: { agreementPct: number }[] } | null, aiEval = readJson("AI-EVAL.json") as { passed: number; total: number; promptVersion: string; engineVersion?: string } | null;
md.push(``, `Checked by their own commands:`, ``,
  aiEval ? `- **The AI paths with a stand-in model** (${code("npm run eval:ai")}): ${aiEval.passed} of ${aiEval.total} cases passed with prompts ${code(aiEval.promptVersion)} on ${code(aiEval.engineVersion ?? "an older engine")}.` : `- **The AI paths with a stand-in model** (${code("npm run eval:ai")}): not recorded.`,
  robust ? `- **How far the answers hold when the assumptions are wrong** (${code("npm run reliability")}, recorded on ${code(robust.engineVersion ?? "an older engine")}): ${robust.rows.length} answers, each tried with the capacities moved at random; they hold in ${Math.min(...robust.rows.map((r) => r.agreementPct))}% to ${Math.max(...robust.rows.map((r) => r.agreementPct))}% of 200 trials (the table in section 4 of the page below used 500, so its shares differ by a few points). ${code("docs/RELIABILITY.md")} explains the low ones.` : `- **Reliability** (${code("npm run reliability")}): not recorded.`);

const day = (x: { measuredAt: string; engineVersion?: string }) => `${String(x.measuredAt).slice(0, 10)}${x.engineVersion === ENGINE_VERSION ? "" : ", older engine"}`;
const perf = readJson("PERF.json"), edit = readJson("EDIT-SPEED.json"), parity = readJson("PARITY.json"), clean = readJson("CLEAN-START.json");
md.push(``, `## 7. Measured outside this report`, ``, `These depend on the machine or need a browser or Docker, so separate scripts write them and this report reads the files. "Older engine" beside a date means that the engine's version has changed since the measurement.`, ``, `| Metric | Target | Result | Measured | How |`, `|---|---|---|---|---|`);
md.push(parity ? `| Parity: golden fixtures in Node and Chromium | identical digests | **${parity.identical}/${parity.fixtures} identical** (${parity.pass ? "pass" : "FAIL"}) | ${day(parity)} | ${code("npm run e2e:parity")} |` : `| Parity: golden fixtures in Node and Chromium | identical digests | not measured | — | ${code("npm run e2e:parity")} |`);
md.push(edit ? `| Edit speed: edit to updated badge, 50-node design, Chromium | p95 < 100 ms | **p50 ${edit.p50_ms} ms, p95 ${edit.p95_ms} ms** (${edit.pass ? "pass" : "FAIL"}) | ${day(edit)} | ${code("npm run e2e:edit-speed")} |` : `| Edit speed: edit to updated badge | p95 < 100 ms | not measured | — | ${code("npm run e2e:edit-speed")} |`);
md.push(clean ? `| Clean start: ${code("docker compose up")} from a fresh copy, no key | no manual step | **${clean.pass ? "pass" : "FAIL"}**: ${clean.summary} | ${day(clean)} | ${clean.how} |` : `| Clean start: ${code("docker compose up")} | no manual step | not measured | — | ${code("docker compose up -d")} |`);
if (perf) for (const [k, v] of Object.entries(perf.results as Record<string, { p50_ms: number; p95_ms: number; runs: number }>)) md.push(`| Timing: ${k} | — | p50 ${v.p50_ms} ms, p95 ${v.p95_ms} ms (${v.runs} runs) | ${day(perf)} | ${code("npm run perf")} (${perf.cpu}) |`);
writeFileSync(resolve(here, "REPORT.md"), md.join("\n") + "\n");
console.log(`golden ${gPass}/${golden.length}, beyond the samples ${xPass}/${extra.length}, properties ${fuzzRuns} (${propFailures.length} failures), sizer ${sizerRows.filter((r) => r.agrees).length}/${sizerRows.length}, fixtures ${fxCorrect}/${fixtureResults.length}, misused figures ${repliesOk}/${replies.length}, advisor grounded ${battery.filter((b) => b.grounded).length}/${battery.length} (untraced ${battery.reduce((s, b) => s + b.untraced, 0)}), architect ${archRows.length} cases, reproducible ${reproducible}`);

// ---------- gates: the eval fails (exit 1) when any measured threshold is missed ----------
const gateFailures: string[] = [];
if (!pricesMatch) gateFailures.push(`Prices differ from the base price chart: ${wrongPrices.join(", ") || "other rows"}`);
if (gPass !== golden.length) gateFailures.push(`golden ${gPass}/${golden.length}`);
if (xPass !== extra.length) gateFailures.push(`cases beyond the samples ${xPass}/${extra.length}`);
if (sureRows.some((r) => !r.ok)) gateFailures.push(`Share of variations that pass is off: ${sureRows.filter((r) => !r.ok).map((r) => `${r.what} (${r.got}% against ${r.exact}%)`).join(", ")}`);
if (readRows.some((r) => !r.ok)) gateFailures.push(`Requirements read wrongly: ${readRows.filter((r) => !r.ok).map((r) => `"${r.text}": ${r.got}, not ${r.want}`).join("; ")}`);
// Measured by other commands and read from their files: a missing or failed measurement fails here too, and so does one of
// an older engine where the engine decides the result. How fast the page or the start is does not depend on its version.
for (const [file, x, how, engineDecides] of [["PARITY.json", parity, "npm run e2e:parity", true], ["AI-EVAL.json", aiEval, "npm run eval:ai", true], ["robustness.json", robust, "npm run reliability -- --update", true], ["EDIT-SPEED.json", edit, "npm run e2e:edit-speed", false], ["CLEAN-START.json", clean, "scripts/clean-start-check.sh", false]] as [string, { engineVersion?: string } | null, string, boolean][]) {
  if (!x) gateFailures.push(`${file} is missing: measure it again (${how})`);
  else if (engineDecides && x.engineVersion !== ENGINE_VERSION) gateFailures.push(`${file} was measured on ${x.engineVersion ?? "an unknown engine"}, not ${ENGINE_VERSION}: measure it again (${how})`);
}
if (aiEval && aiEval.promptVersion !== PROMPT_VERSION) gateFailures.push(`AI-EVAL.json was measured with ${aiEval.promptVersion ?? "unknown prompts"}, not ${PROMPT_VERSION}: measure it again (npm run eval:ai)`);
if (parity && parity.pass !== true) gateFailures.push("Browser and server digests differ (PARITY.json)");
if (edit && edit.pass !== true) gateFailures.push(`Edit speed is over its target (EDIT-SPEED.json: p95 ${edit.p95_ms} ms)`);
if (clean && clean.pass !== true) gateFailures.push("The clean start failed (CLEAN-START.json)");
if (aiEval && aiEval.passed !== aiEval.total) gateFailures.push(`AI paths: ${aiEval.passed} of ${aiEval.total} cases passed (AI-EVAL.json)`);
if (propFailures.length) gateFailures.push(`Property failures: ${propFailures.length}`);
if (sizerRows.some((r) => !r.agrees)) gateFailures.push(`Sizer disagrees with the exhaustive search: ${sizerRows.filter((r) => !r.agrees).map((r) => r.case).join(", ")}`);
if (repliesOk !== replies.length) gateFailures.push(`Replies that misuse a real figure, classified wrongly: ${replies.filter((r) => r.got !== r.expected).map((r) => r.text).join(" | ")}`);
if (fxCorrect !== fixtureResults.length) gateFailures.push(`Gate fixtures classified wrongly: ${fixtureResults.filter((f) => !f.correct).map((f) => f.id).join(", ")}`);
const untracedTotal = battery.reduce((s, b) => s + b.untraced, 0);
if (untracedTotal > 0) gateFailures.push(`Untraced numerals in Advisor answers: ${untracedTotal}`);
if (battery.some((b) => !b.grounded)) gateFailures.push(`Advisor answers not grounded: ${battery.filter((b) => !b.grounded).length}`);
if (archRows.some((r) => !r.holds)) gateFailures.push(`Architect cases failing: ${archRows.filter((r) => !r.holds).map((r) => r.id).join(", ")}`);
if (archRows.some((r) => !r.expected)) gateFailures.push(`Architect answers other than the ones written down: ${archRows.filter((r) => !r.expected).map((r) => `${r.id} (${r.verdict}, ${money(r.best)})`).join(", ")}`);
if (sizerRows.filter((r) => r.free !== r.sizer).length < 3) gateFailures.push("Fewer than three cases have a latency limit that decides the sizes");
if (archRows.some((r) => !r.asGood)) gateFailures.push(`Architect dearer than a further search: ${archRows.filter((r) => !r.asGood).map((r) => `${r.id} (${money(r.best)} against ${money(r.further)})`).join(", ")}`);
if (battery.some((b) => !b.right)) gateFailures.push(`Advisor recommends the wrong option: ${battery.filter((b) => !b.right).map((b) => `${b.sample}: ${b.question}`).join(", ")}`);
if (otherRows.some((o) => !o.ok)) gateFailures.push(`Review or budget: ${otherRows.filter((o) => !o.ok).map((o) => o.case).join(", ")}`);
if (!reproducible) gateFailures.push("Architect ledgers differ between two identical runs");
if (gateFailures.length) {
  console.error(`EVAL FAILED:\n- ${gateFailures.join("\n- ")}`);
  process.exitCode = 1;
}
