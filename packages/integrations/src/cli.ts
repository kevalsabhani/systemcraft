// The command line. Exit codes: 0 the check passes, 1 it fails, 2 the command or its input is wrong.
import { readFileSync, writeFileSync } from "node:fs";
import { VERSION, stamped } from "@systemcraft/knowledge";
import type { Architecture } from "@systemcraft/shared";
import { parseArgs } from "node:util";
import { compareAzure, compareRegions, planBudget, reviewDesign, type Observed } from "@systemcraft/engine";
import { execFileSync } from "node:child_process";
import { budgetMarkdown, decodeText, exportAws, importAws, isAwsExport, observedFrom, reviewMarkdown, calibrate, cell, checkDesign, compareBill, compareWithMetrics, importCompose, importTerraform, ImportError, parseDesign, parseMetrics, typicalError, type Comparison, type ImportResult } from "./index";

/** Every command: how it is called, what it does and the options it takes. */
const COMMANDS: Record<string, { use: string[]; does: string; about: string; options: string[]; files: [number, number] }> = {
  check: {
    use: ["check DESIGN.json [--budget USD] [--max-latency MS] [--profile standard|advanced|production]", "      [--baseline OLD.json] [--max-cost-increase PCT] [--format markdown|json]"],
    does: "Check a design against its limits",
    about: `Exits with 1 when the design breaks a limit.
--max-cost-increase compares with the design in --baseline. In a build, where a new design has nothing to compare with,
give an empty --baseline "" and the increase is not checked.`,
    options: ["budget", "max-latency", "profile", "baseline", "max-cost-increase", "format"], files: [1, 1],
  },
  import: {
    use: ["import terraform PLAN.json [-o DESIGN.json]", "import compose docker-compose.yml [-o DESIGN.json]", "import aws EXPORT.json [-o DESIGN.json]"],
    does: "Turn infrastructure code or an AWS export into a design",
    about: `The Terraform plan comes from: terraform show -json plan.out > plan.json
The AWS export comes from: systemcraft export-aws
What was assumed or left out is listed on standard error. Without -o the design goes to standard output.`,
    options: ["output"], files: [2, 2],
  },
  review: {
    use: ["review DESIGN.json [--metrics METRICS] [--format markdown|json] [--fail-on high|medium|low] [-o FIXED.json]"],
    does: "List what to fix in a system that already runs",
    about: `Findings, most serious first, with their evidence and AWS's rule for each. The file can also be an AWS export.
-o saves the design with the safe fixes made. --fail-on exits with 1 when there is a finding of that level or above.`,
    options: ["metrics", "format", "fail-on", "output"], files: [1, 1],
  },
  "export-aws": {
    use: ["export-aws -o EXPORT.json [--region REGION] [--aws-profile NAME] [--days 14]"],
    does: "Read your AWS account with your own AWS CLI",
    about: `Reads which components there are, their sizes and two weeks of their metrics. It only lists and describes. It reads no
stored data, no environment variables and no secrets, and it writes one file for you to look through.
AWS charges about 1 cent for every 1,000 metrics read.`,
    options: ["output", "region", "aws-profile", "days"], files: [0, 0],
  },
  "plan-budget": {
    use: ["plan-budget DESIGN.json --budget USD [--allow-swaps] [--format markdown|json] [-o DESIGN.json]"],
    does: "Show what a fixed monthly budget buys",
    about: `The safest design that fits, the traffic it carries and what could be given up. Exits with 1 when nothing fits.
Uses the production profile, whatever profile the design has. The result says what it leaves out.`,
    options: ["budget", "allow-swaps", "format", "output"], files: [1, 1],
  },
  calibrate: {
    use: ["calibrate DESIGN.json METRICS [-o DESIGN.json]"],
    does: "Set capacities from your own metrics",
    about: `Sets each component's capacity from measured rps and cpu, and shows how far the predictions are from what was measured.
METRICS: CSV (time,node,metric,value), CloudWatch get-metric-data output or a Prometheus range query.`,
    options: ["output"], files: [2, 2],
  },
  "compare-metrics": { use: ["compare-metrics DESIGN.json METRICS [--max-error PCT]"], does: "Compare predictions with your metrics", about: "METRICS as for calibrate. --max-error exits with 1 when the typical error is higher.", options: ["max-error"], files: [2, 2] },
  "compare-bill": { use: ["compare-bill DESIGN.json BILL.json [--max-error PCT]"], does: "Compare the predicted cost with an AWS bill", about: `The bill comes from: aws ce get-cost-and-usage … --group-by Type=DIMENSION,Key=SERVICE
--max-error exits with 1 when the total is further off.`, options: ["max-error"], files: [2, 2] },
  "compare-cloud": { use: ["compare-cloud DESIGN.json"], does: "Price the same quantities on Azure", about: "Azure's list prices. Cost only: speed, limits and discounts differ between clouds.", options: [], files: [1, 1] },
  "compare-regions": { use: ["compare-regions DESIGN.json"], does: "Price the design in other AWS regions, cheapest first", about: "Uses the production profile. Cost only: a region far from your users adds latency.", options: [], files: [1, 1] },
};
const HELP = `systemcraft ${VERSION}: check architecture designs from the command line
Experimental: commands and their output may change before 1.0.0.

${Object.entries(COMMANDS).map(([name, c]) => `  ${name.padEnd(17)}${c.does}`).join("\n")}

  systemcraft COMMAND --help    how to use one command
  systemcraft --version

Exit codes: 0 passes, 1 a limit is broken, 2 the command or a file is wrong.
Nothing is sent anywhere: every command works on local files, except export-aws, which asks your own AWS account.`;
const helpFor = (cmd: string) => { const c = COMMANDS[cmd]; return `${c.does}.\n\n${c.use.map((u) => (u.startsWith(" ") ? `  ${u}` : `  systemcraft ${u}`)).join("\n")}\n\n${c.about}`; };

const WHY: Record<string, string> = { ENOENT: "no such file or folder", EISDIR: "it is a folder", EACCES: "no permission", EPERM: "no permission", ENOSPC: "the disk is full", EROFS: "the disk is read-only" };
const why = (e: unknown) => { const { code = "error" } = e as NodeJS.ErrnoException; return WHY[code] ?? code; };
const read = (f: string | undefined, what: string): string => {
  if (!f) throw new ImportError(`Name the ${what}.`);
  let text: string;
  try { text = decodeText(readFileSync(f)); } catch (e) { throw new ImportError(`Cannot read ${f}: ${why(e)}`); }
  if (!text.trim()) throw new ImportError(`${f} is empty`);
  return text;
};
const write = (f: string, text: string) => { try { writeFileSync(f, `${text}\n`); } catch (e) { throw new ImportError(`Cannot write ${f}: ${why(e)}`); } };
const out = (s: string) => process.stdout.write(`${s}\n`);
const pct = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const errors = (c: Comparison[]) => ["| Component | Metric | Predicted | Measured | Error |", "|---|---|---|---|---|", ...c.map((x) => `| ${x.node} | ${x.metric} | ${x.predicted.toFixed(1)} | ${x.observed.toFixed(1)} | ${pct(x.errorPct)} |`)].join("\n");

/** Only plan-budget is asynchronous, as its search is. */
export function main(argv: string[]): number | Promise<number> {
  let see = "systemcraft --help";
  try {
    const { values: v, positionals: [cmd, ...args] } = parseArgs({ args: argv, allowPositionals: true, options: {
      help: { type: "boolean", short: "h" }, version: { type: "boolean" }, budget: { type: "string" }, "max-latency": { type: "string" }, profile: { type: "string" }, baseline: { type: "string" },
      "max-cost-increase": { type: "string" }, "max-error": { type: "string" }, format: { type: "string" }, metrics: { type: "string" }, "fail-on": { type: "string" }, region: { type: "string" }, "aws-profile": { type: "string" }, days: { type: "string" }, "allow-swaps": { type: "boolean" }, output: { type: "string", short: "o" },
    } });
    if (v.version) { out(`systemcraft ${VERSION} (experimental)`); return 0; }
    const known = (name: string | undefined): name is string => !!name && Object.hasOwn(COMMANDS, name);
    if (cmd === "help" || v.help || !cmd) { const about = cmd === "help" ? args[0] : cmd; out(known(about) ? helpFor(about) : HELP); return cmd || v.help ? 0 : 2; }
    if (!known(cmd)) throw new ImportError(`Unknown command "${cmd}"`);
    see = `systemcraft ${cmd} --help`;
    const { options, files } = COMMANDS[cmd];
    const extra = Object.keys(v).find((o) => !options.includes(o));
    if (extra) throw new ImportError(`${cmd} has no option --${extra}`);
    if (args.length > files[1]) throw new ImportError(`${cmd} does not know what to do with "${args[files[1]]}"`);
    if (v.format !== undefined && !["markdown", "json"].includes(v.format)) throw new ImportError("--format must be markdown or json");
    const amount = (k: "budget" | "max-latency" | "max-cost-increase" | "max-error" | "days"): number | undefined => {
      if (v[k] === undefined) return undefined;
      const n = Number(v[k]);
      if (v[k]!.trim() === "" || !Number.isFinite(n) || n < 0) throw new ImportError(`--${k} must be a number of zero or more, not "${v[k]}"`);
      return n;
    };
    const save = (a: Architecture) => { const s = JSON.stringify(stamped(a), null, 2); if (v.output) write(v.output, s); else out(s); };
    switch (cmd) {
      case "check": {
        if (v.profile && !["standard", "advanced", "production"].includes(v.profile)) throw new ImportError("--profile must be standard, advanced or production");
        if (v["max-cost-increase"] !== undefined && v.baseline === undefined) throw new ImportError("--max-cost-increase needs --baseline");
        const r = checkDesign(parseDesign(read(args[0], "design file")), { budget: amount("budget"), maxLatencyMs: amount("max-latency"), profile: v.profile as "standard" | undefined, baseline: v.baseline ? parseDesign(read(v.baseline, "baseline")) : undefined, maxCostIncreasePct: amount("max-cost-increase") });
        if (v.format === "json") out(JSON.stringify({ ok: r.ok, failures: r.failures, warnings: r.warnings, verdict: r.result.verdict, monthlyCost: r.result.monthlyCost.value, latencyMs: r.result.latency.mean.value, runId: r.result.runId }, null, 2)); else out(r.markdown);
        return r.ok ? 0 : 1;
      }
      case "import": {
        const from: Record<string, (s: string) => ImportResult> = { terraform: importTerraform, compose: importCompose, aws: importAws };
        if (!from[args[0]]) throw new ImportError("Say what to import: terraform, compose or aws");
        const r = from[args[0]](read(args[1], "file to import"));
        for (const n of r.notes) process.stderr.write(`${n.level}: ${n.text}\n`);
        save(r.architecture);
        return 0;
      }
      case "review": {
        const fail = v["fail-on"];
        if (fail && !["high", "medium", "low"].includes(fail)) throw new ImportError("--fail-on must be high, medium or low");
        const file = read(args[0], "design file");
        let seen: Observed = {}, design;
        if (isAwsExport(file)) { const i = importAws(file); design = i.architecture; seen = i.observed ?? {}; for (const n of i.notes) process.stderr.write(`${n.level}: ${n.text}\n`); }
        else design = parseDesign(file);
        if (v.metrics) seen = { ...seen, ...observedFrom(design, parseMetrics(read(v.metrics, "metrics file"))) };
        const r = reviewDesign(design, seen);
        if (r.result.verdict === "INVALID") throw new ImportError(`The design has errors: ${r.notes.join(" ")}`);
        out(v.format === "json" ? JSON.stringify({ monthlyCost: r.result.monthlyCost.value, findings: r.findings, notes: r.notes, together: r.together && { applied: r.together.applied, monthlyCost: r.together.result.monthlyCost.value } }, null, 2) : reviewMarkdown(r));
        if (v.output) write(v.output, JSON.stringify(stamped((r.together ?? r).architecture), null, 2));
        const levels = ["high", "medium", "low"];
        return fail && r.findings.some((f) => levels.indexOf(f.severity) <= levels.indexOf(fail)) ? 1 : 0;
      }
      case "export-aws": {
        if (!v.output) throw new ImportError("Name the file to write, for example: systemcraft export-aws -o aws.json");
        const more = [...(v.region ? ["--region", v.region] : []), ...(v["aws-profile"] ? ["--profile", v["aws-profile"]] : []), "--output", "json", "--no-cli-pager"];
        const days = amount("days") ?? 14;
        if (days < 1 || days > 60) throw new ImportError("--days must be from 1 to 60: AWS keeps five-minute metrics for 63 days");
        const x = exportAws((a) => {
          try { return JSON.parse(execFileSync("aws", [...a, ...more], { encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "pipe"] }) || "{}"); }
          catch (e) {
            const x = e as NodeJS.ErrnoException & { stderr?: string };
            throw new ImportError(x.code === "ENOENT" ? "The AWS command line is not installed. See https://aws.amazon.com/cli/" : (x.stderr ?? x.message).trim().split("\n").pop()!);
          }
        }, { now: new Date(), days, log: (s) => process.stderr.write(`${s}\n`) });
        write(v.output, JSON.stringify(x, null, 1));
        out(`Wrote ${v.output}. Look through it, then open it in SystemCraft or run: systemcraft review ${v.output}`);
        return 0;
      }
      case "plan-budget": {
        const budget = amount("budget");
        if (budget === undefined) throw new ImportError("Give the budget in dollars a month: --budget 500");
        const design = parseDesign(read(args[0], "design file"));
        return planBudget({ ...design, profile: "production" }, budget, { allowSwaps: v["allow-swaps"] }).then((plan) => {
          out(v.format === "json" ? JSON.stringify({ ...plan, levels: plan.levels.map(({ result: _r, architecture: _a, ...l }) => l) }, null, 2) : budgetMarkdown(plan));
          const best = plan.levels.find((l) => l.id === plan.recommended);
          if (v.output && best) write(v.output, JSON.stringify(best.architecture && stamped(best.architecture), null, 2));
          return best ? 0 : 1;
        }).catch((e: Error) => { process.stderr.write(`systemcraft: ${e.message}\n`); return 2; });
      }
      case "calibrate": {
        const r = calibrate(parseDesign(read(args[0], "design file")), parseMetrics(read(args[1], "metrics file")));
        const say = (s: string) => process.stderr.write(`${s}\n`);
        for (const p of r.parts) say(`${p.node}: ${p.capacityRps === null ? "kept as it was" : `${p.capacityRps} requests a second a replica (fit ${p.r2!.toFixed(2)}, ${p.points} minutes)`}${p.kneePct ? `; latency doubles above ${p.kneePct}% CPU` : ""}${p.note ? `; ${p.note}` : ""}`);
        const [b, a] = [typicalError(r.before), typicalError(r.after)];
        if (a !== null) say(`\nOn the last 30% of the period, which the fit did not see, the typical error went from ${b!.toFixed(1)}% to ${a.toFixed(1)}%.\n\n${errors(r.after)}`);
        save(r.architecture);
        return 0;
      }
      case "compare-cloud": {
        const c = compareAzure(parseDesign(read(args[0], "design file")));
        if (!c) throw new ImportError("The design has errors. List them with: systemcraft check");
        const usd = (n: number | null) => (n === null ? "no equivalent priced" : `$${n.toFixed(2)}`);
        out(["| Part of the bill | AWS | Azure | On Azure |", "|---|---|---|---|", ...c.lines.map((l) => `| ${cell(l.description)} | ${usd(l.aws)} | ${usd(l.azure)} | ${l.service ?? ""} |`), `| **Total of what both price** | **${usd(c.aws)}** | **${usd(c.azure)}** | |`,
          "", `Azure list prices, ${c.region}, read ${c.readOn}. Cost only: speed, limits and discounts differ between clouds.${c.notPriced > 0 ? ` ${usd(c.notPriced)} of AWS cost has no equivalent here and is in neither total.` : ""}`, ...c.notes.map((n) => `- ${n}`)].join("\n"));
        return 0;
      }
      case "compare-regions": {
        const c = compareRegions(parseDesign(read(args[0], "design file")));
        if (!c) throw new ImportError("The design has errors. List them with: systemcraft check");
        const row = (name: string, id: string, cost: number, d: string) => `| ${name} (${id}) | $${cost.toFixed(2)} | ${d} |`;
        out(["| Region | Cost a month | Difference |", "|---|---|---|", row(c.home.name, c.home.id, c.home.cost, "—"), ...c.regions.map((r) => row(r.name, r.id, r.cost, pct(r.differencePct))),
          "", `AWS list prices, read ${c.readOn}, using the production profile. Cost only: a region far from your users adds latency.`,
          ...c.regions.filter((r) => r.notPriced.length).map((r) => `${r.name}: no price read for ${r.notPriced.map(cell).join(", ")}, counted as in ${c.home.name}.`)].join("\n"));
        return 0;
      }
      case "compare-metrics": case "compare-bill": {
        const design = parseDesign(read(args[0], "design file")), max = amount("max-error");
        let error: number | null;
        if (cmd === "compare-metrics") {
          const c = compareWithMetrics(design, parseMetrics(read(args[1], "metrics file")));
          if (!c.length) throw new ImportError("Nothing to compare: the metrics need the rps of the component where requests enter.");
          error = typicalError(c);
          out(`${errors(c)}\n\nTypical error: ${error!.toFixed(1)}%.`);
        } else {
          const b = compareBill(design, read(args[1], "bill"));
          const usd = (x: number) => `$${x.toFixed(2)}`;
          out(["| Service | Predicted a month | Billed a month | Error |", "|---|---|---|---|", ...[...b.lines, b.total].map((l) => `| ${l.service} | ${usd(l.predicted)} | ${usd(l.actual)} | ${pct(l.errorPct)} |`)].join("\n"));
          out(`\nThe bill covers ${b.days} days, scaled to a month of 730 hours. Predicted but shown under other names on a bill (data transfer, logs, requests of components AWS bills elsewhere): ${usd(b.shared)}.`);
          if (b.notInDesign.length) out(`Billed but not in the design: ${b.notInDesign.slice(0, 10).map((x) => `${x.service} ${usd(x.actual)}`).join(", ")}.`);
          error = b.total.errorPct === null ? null : Math.abs(b.total.errorPct);
        }
        return max !== undefined && (error === null || error > max) ? 1 : 0;
      }
      default: throw new ImportError(`Unknown command "${cmd}"`);
    }
  } catch (e) {
    const misused = String((e as { code?: string }).code).startsWith("ERR_PARSE_ARGS");
    // Node adds advice about "--" after the first sentence
    const text = misused ? (e as Error).message.split(". ")[0] : e instanceof ImportError ? (e as Error).message : `This is a fault in SystemCraft. Please report it.\n${(e as Error).stack}`;
    process.stderr.write(`systemcraft: ${text}\n${misused || e instanceof ImportError ? `See: ${see}\n` : ""}`);
    return 2;
  }
}
