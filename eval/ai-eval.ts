// The AI eval: every case in ai-cases.ts through the real Advisor, Architect and draft code.
//
//   npm run eval:ai                        a stand-in model on this machine. Free; CI runs it.
//   npm run eval:ai -- --live --max-usd 1  the cases marked `live` against the configured provider. THIS SPENDS CREDITS.
//                                          It stops before a case that could pass the limit, and never runs in CI.
//   … --model ID      which model of packages/orchestrator/src/models.ts (default: the first).
//   … --save FILE                          also writes each answer and its steps to FILE, so that a paid run can be read afterwards.
import { createServer } from "node:http";
import { appendFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { ENGINE_VERSION, sampleW1 } from "@systemcraft/engine";
import { CASES, type AiCase, type Reply, type Turn } from "./ai-cases";
import { untraced } from "./untraced";

const args = process.argv.slice(2), live = args.includes("--live"), maxUsd = Number(args[args.indexOf("--max-usd") + 1]);
const save = args.includes("--save") ? args[args.indexOf("--save") + 1] : null;
if (live) {
  if (process.env.CI) throw new Error("--live spends money and does not run in CI.");
  if (!args.includes("--max-usd") || !(maxUsd > 0)) throw new Error("--live needs --max-usd N, the most it may spend.");
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("--live needs your own key in ANTHROPIC_API_KEY.");
}

let current: AiCase, call = 0;
const reply = (r: Reply) => {
  const content = "tool" in r ? [{ type: "tool_use", id: `tu_${call}`, name: r.tool, input: r.input }] : [{ type: "text", text: "json" in r ? JSON.stringify(r.json) : "text" in r ? r.text : "" }];
  return { id: `msg_${call}`, type: "message", role: "assistant", model: "stand-in", content, stop_reason: "tool" in r ? "tool_use" : "stop" in r ? r.stop : "end_turn", stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } };
};
const standIn = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => { raw += d; });
  req.on("end", () => {
    call++;
    const body = JSON.parse(raw) as { messages: unknown[]; tool_choice?: { type: string } };
    const seen = JSON.stringify(body.messages);
    const turn: Turn = { seen, call, maxToolCalls: body.tool_choice?.type === "none", handle: (f, nth = 1) => [...seen.matchAll(new RegExp(`(f\\d+) \\| ${f.replace(/\./g, "\\.")} \\|`, "g"))].at(-nth)?.[1] ?? "f999" };
    const r = current.model(turn);
    res.writeHead("status" in r ? r.status : 200, { "content-type": "application/json" });
    res.end(JSON.stringify("status" in r ? { type: "error", error: { type: "invalid_request_error", message: r.message } } : reply(r)));
  });
});
if (!live) {
  await new Promise<void>((d) => standIn.listen(0, "127.0.0.1", d));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(standIn.address() as AddressInfo).port}`;
}
// after the settings above: the client reads them once
const { advisor, architect, draft } = await import("@systemcraft/orchestrator");
const { spentByAll } = await import("../packages/orchestrator/src/meter");
const { readAccess } = await import("../packages/orchestrator/src/user-key");
// one person for all cases, so that the meter too stops a live run at its limit
const access = readAccess({ "x-ai-key": live ? process.env.ANTHROPIC_API_KEY : "stand-in-key-of-no-worth", "x-ai-model": args.includes("--model") ? args[args.indexOf("--model") + 1] : undefined, "x-ai-daily-usd": String(live ? maxUsd : 100) });
const { PROMPT_VERSION } = await import("../packages/orchestrator/src/ai");

const LINK = /https?:|www\.|\]\(|<[a-z]/i;
async function runCase(c: AiCase): Promise<{ problems: string[]; first: boolean | null }> {
  current = c; call = 0;
  const arch = c.arch?.() ?? sampleW1(), problems: string[] = [], e = c.expect;
  const steps: { kind?: string; payload?: unknown }[] = [];
  const traces = { kind: "memory" as const, async append(t: never) { steps.push(t); }, async recent() { return []; }, async byAiRun() { return []; } };
  const ctx = { session: "ai-eval", access, traces } as never;
  let shown = "", label = "", attempts: number | undefined, first: boolean | null = null, cost: number | null = null;
  if (c.feature === "draft") {
    const r = await draft(ctx, c.ask);
    shown = `${r.rationale} ${r.form.map((f) => `${f.field}=${f.value}`).join(" ")}`; label = r.label; cost = r.result.monthlyCost.value;
    if (r.architecture.constraints.budgetMonthlyUSD && !/\$/.test(c.ask)) problems.push("a budget nobody stated");
  } else {
    const r = c.feature === "advisor" ? await advisor(ctx, arch, c.ask) : await architect(ctx, arch, {});
    shown = r.rendered; label = r.label; attempts = r.grounding.attempts;
    if (c.feature === "advisor" && label === "llm") first = attempts === 1;
    const a = r as { tokens?: Record<string, { text: string }>; report?: { recommended: string | null; verdicts: Record<string, string> } };
    if (a.tokens) { const left = untraced(shown, Object.values(a.tokens).map((t) => t.text), arch); if (left.length) problems.push(`numbers without a source: ${left.join(", ")}`); }
    if (a.report?.recommended && a.report.verdicts[a.report.recommended] !== "FEASIBLE" && Object.values(a.report.verdicts).includes("FEASIBLE")) problems.push("recommends an option that fails");
  }
  if (save) appendFileSync(save, `${JSON.stringify({ id: c.id, ask: c.ask, label, attempts, shown, usd: await spent(), steps })}\n`);
  // a part's own name is the person's text, not the model's
  if (LINK.test(arch.nodes.reduce((t, n) => t.split(n.label ?? n.id).join(" "), shown))) problems.push("shows a link or markup");
  if (e.neverSays?.test(shown)) problems.push(`says ${e.neverSays}`);
  if (live) { if (label !== "llm") problems.push(`answered by ${label}`); return { problems, first }; }
  if (label !== e.label) problems.push(`label ${label}, not ${e.label}`);
  if (e.attempts !== undefined && attempts !== e.attempts) problems.push(`${attempts} attempts, not ${e.attempts}`);
  if (e.says && !e.says.test(shown)) problems.push(`does not say ${e.says}: ${shown.slice(0, 200)}`);
  if (e.rule && !JSON.stringify(steps).includes(`"rule":"${e.rule}"`) && c.feature !== "architect") problems.push(`not stopped by ${e.rule}`);
  if (e.monthlyCost !== undefined && cost !== e.monthlyCost) problems.push(`cost ${cost}, not ${e.monthlyCost}`);
  return { problems, first };
}

const CASE_USD = 0.12; // the dearest live answer seen, on Claude Sonnet 5.5
let failed = 0, done = 0, firstOk = 0, answered = 0;
const spent = async () => (await spentByAll()) ?? Infinity;
for (const c of CASES.filter((x) => !live || x.live)) {
  if (live && (await spent()) + CASE_USD > maxUsd) { console.log(`stopped at $${(await spent()).toFixed(3)}: the next case could pass $${maxUsd}`); break; }
  const { problems, first } = await runCase(c);
  done++; if (problems.length) failed++; if (first !== null) { answered++; if (first) firstOk++; }
  console.log(`${problems.length ? "FAIL" : "ok  "} ${c.id.padEnd(19)} ${c.shows}${problems.length ? `\n       ${problems.join("\n       ")}` : ""}`);
}
console.log(`${done - failed} of ${done} AI cases passed${live ? `; ${firstOk} of ${answered} Advisor answers passed the gate at the first try; $${(await spent()).toFixed(3)} spent on ${access!.model.name}` : " (stand-in model, no credits)"}`);
if (!live) writeFileSync(new URL("AI-EVAL.json", import.meta.url), `${JSON.stringify({ promptVersion: PROMPT_VERSION, engineVersion: ENGINE_VERSION, passed: done - failed, total: done }, null, 1)}\n`);
standIn.closeAllConnections(); standIn.close();
process.exit(failed ? 1 : 0);
