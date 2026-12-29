// The Architect: find the cheapest feasible design that respects every confirmed constraint.
// The Sizer chooses every size; a proposer (the deterministic one here, or an LLM through a hook) chooses
// structural mutations. Every candidate is one ledger step. Every limit is a count, never a time.
import type { Architecture, ArchitectResult, CheckId, DecisionCode, EngineResult, LedgerStep, Mutation, QualConstraint } from "@systemcraft/shared";
import { getType } from "@systemcraft/knowledge";
import { prepare } from "./model";
import { runEngine } from "./engine";
import { applyAll, balancerFeedsQueue, clone, describeMutation, listCacheRemovals, listMutations, mutationId, parseMutationId } from "./mutations";
import { breaksConstraint, CONSTRAINT_WORDS, violates } from "./constraints";
import { typeAdded } from "./options";
import { planningCost } from "./sizer";
import { readRules, rulesText } from "./rules";
import { statedLimits } from "./draft";
import { sizing, type SizerOutput } from "./sizer";
import { systemCosts } from "./formulas";
import { canonicalJSON, cmpStr, finishPausing, sha256Hex } from "./util";

const usd = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export interface ArchitectPlan { mutations: string[]; reason?: string; predictions?: { figure: string; direction: "up" | "down" | "same" }[] }

export interface ProposerContext {
  round: number;
  anchor: { architecture: Architecture; result: EngineResult; mutations: string[] };
  legal: { id: string; description: string }[];
  digest: { mutations: string[]; decision: DecisionCode; totalCost: number | null }[];
  constraints: QualConstraint[];
}

export interface ArchitectOptions {
  constraints?: QualConstraint[];
  /** what the design is for, in the person's words: the rules in it are read by code and kept like `constraints` */
  requirement?: string;
  /** the design already carries the limits of the requirement, as a draft's form does: they are not read again */
  ownLimits?: boolean;
  /** rules read from the requirement that the person has turned down, as "kind:node" */
  skipRules?: string[];
  /** component types that must not be added */
  refuse?: string[];
  /** assumptions the engineer confirmed; an unconfirmed one leaves its mutation kind out of the run */
  assumptions?: { cacheHitRatio?: boolean; completionWindow?: boolean };
  maxRounds?: number;
  maxCandidates?: number;
  maxEvaluations?: number;
  /** LLM proposer; returns null when unavailable or rejected (the deterministic proposer then runs) */
  proposer?: (ctx: ProposerContext) => Promise<ArchitectPlan[] | null>;
  /** awaited before each candidate: lets a server answer others meanwhile, and stops the run when it throws */
  pause?: () => Promise<void>;
}

interface Cand {
  step: number;
  mutations: Mutation[];
  architecture: Architecture | null;
  sizer: SizerOutput | null;
  result: EngineResult | null;
  failed: CheckId[];
  /** how many of the asked-for constraints this design does not meet */
  broken: number;
}

/** Tries of a further change on top of another in one run: a change that pays only together with a second is still found. */
const MAX_PAIRS = 80;

const CHECK_ORDER: CheckId[] = ["capacity", "drain", "limits", "budget", "latency"];

function topologyKey(a: Architecture): string {
  return sha256Hex(canonicalJSON({
    nodes: a.nodes.map((n) => [n.id, getType(n.type)?.id ?? n.type]).sort((x, y) => cmpStr(x[0], y[0])),
    edges: a.edges.map((e) => [`${e.from}~${e.to}`, e.mode, e.traffic ?? e.ops ?? "both", e.ratio ?? 1]).sort((x, y) => cmpStr(x[0] as string, y[0] as string)),
  }));
}

/** Each change described against the design as it stood just before it, so a part an earlier change added (a queue)
 *  is named by its label, not its generated id. */
export function describeSteps(base: Architecture, muts: Mutation[]): string[] {
  const out: string[] = [];
  let cur = base;
  for (const m of muts) {
    out.push(describeMutation(m, cur));
    const ap = applyAll(cur, [m]);
    if (ap.ok) cur = ap.arch;
  }
  return out;
}

/** The label of a buffer that a change added somewhere upstream of a node, or null. */
function addedQueueUpstream(base: Architecture, best: Architecture, node: string): string | null {
  const had = new Set(base.nodes.map((n) => n.id));
  const seen = new Set<string>(), stack = [node];
  while (stack.length) {
    const id = stack.pop()!;
    for (const e of best.edges) if (e.to === id && !seen.has(e.from)) {
      seen.add(e.from);
      const n = best.nodes.find((x) => x.id === e.from);
      if (n && !had.has(n.id) && getType(n.type)?.trait === "buffer") return n.label || n.id;
      stack.push(e.from);
    }
  }
  return null;
}

function better(a: Cand, b: Cand): boolean {
  // is a better than b?
  const fa = a.result?.verdict === "FEASIBLE", fb = b.result?.verdict === "FEASIBLE";
  if (fa !== fb) return fa;
  // of two designs that pass, the one that also keeps the constraints, even if it costs more
  if (fa && a.broken !== b.broken) return a.broken < b.broken;
  // the price to plan for: the total alone can count copies between peaks that would be too slow
  const price = (c: Cand) => (c.result ? planningCost(c.result) : null) ?? Infinity, ca = price(a), cb = price(b);
  if (!fa && a.failed.length !== b.failed.length) return a.failed.length < b.failed.length;
  if (a.broken !== b.broken) return a.broken < b.broken;
  if (ca !== cb) return ca < cb;
  if (a.mutations.length !== b.mutations.length) return a.mutations.length < b.mutations.length;
  return cmpStr(a.mutations.map(mutationId).join(","), b.mutations.map(mutationId).join(",")) < 0;
}

/** A design whose parts all have at least one copy, so that a start with none is sized like any other. */
function withCopies(a: Architecture): Architecture {
  if (a.nodes.every((n) => Number.isInteger(n.tier.replicas) && n.tier.replicas >= 1)) return a;
  const out = clone(a);
  for (const n of out.nodes) if (!Number.isInteger(n.tier.replicas) || n.tier.replicas < 1) n.tier.replicas = 1;
  return out;
}

/** How many designs a run sized. The ledger also lists proposals that were refused before that, or that lead to a design it had already. */
export const designsTried = (ledger: LedgerStep[]): number => ledger.filter((l) => !["ILLEGAL_STEP", "DUPLICATE_TOPOLOGY", "BREAKS_CONSTRAINT"].includes(l.decision)).length;

export async function runArchitect(given: Architecture, o: ArchitectOptions = {}): Promise<ArchitectResult> {
  const limitText = /\b(?:surviv|tolerat|withstand|cope|los(?:e|ing|s)|fail|crash|budget|under|below|within|at\s+most|\$\s*\d|\d\s*ms\b)/i;
  const limits = o.requirement?.trim() && !o.ownLimits ? statedLimits(o.requirement) : null;
  const design = limits?.words.length ? { ...given, constraints: { ...given.constraints, ...limits.constraints } } : given;
  const base = withCopies(design);
  const said = o.requirement?.trim() ? readRules(base, o.requirement) : null;
  const key = (c: QualConstraint) => `${c.kind}:${c.node}`;
  if (said) said.constraints = said.constraints.filter((c) => !o.skipRules?.includes(key(c)));
  if (said && limits?.words.length) said.unread = said.unread.filter((u) => !limitText.test(u));
  const constraints: QualConstraint[] = [...(o.constraints ?? [])];
  for (const { kind, node } of said?.constraints ?? []) if (!constraints.some((x) => key(x) === key({ kind, node }))) constraints.push({ kind, node });
  const refuse = [...new Set([...(o.refuse ?? []), ...(said?.refuse ?? [])])];
  /** the part it would add was ruled out */
  const ruledOut = (m: Mutation) => refuse.includes(typeAdded(m) ?? "") || (!!said?.resizeOnly && m.kind !== "set_tier" && m.kind !== "set_replicas");
  /** parts of a kind the requirement wants none of ("no cache") */
  const unwanted = (a: Architecture) => a.nodes.filter((n) => said?.absent.includes(getType(n.type)?.id ?? ""));
  /** how many of the rules a design breaks */
  const brokenBy = (a: Architecture) => constraints.filter((c) => violates(a, c)).length + unwanted(a).length;
  /** the change may be proposed: a load balancer cannot write to a queue, and a part that was ruled out is not added */
  const open = (arch: Architecture, m: Mutation) => !balancerFeedsQueue(arch, m) && !ruledOut(m);
  const cacheOk = o.assumptions?.cacheHitRatio ?? true;
  const windowOk = o.assumptions?.completionWindow ?? true;
  const maxRounds = o.maxRounds ?? 6, maxCand = o.maxCandidates ?? 100, maxEval = o.maxEvaluations ?? 5_000_000;
  const start = runEngine(design, { skipReliability: true });
  const ledger: LedgerStep[] = [];
  let evaluations = 0;
  const p = prepare(base);
  const notes: string[] = [];
  if (said && !(limits?.words.length && !said.constraints.length && !said.refuse.length && !said.unread.length && !said.absent.length && !said.resizeOnly)) notes.push(rulesText(base, said));
  if (limits?.words.length) notes.push(`Limits taken from your requirement, instead of the design's own: ${limits.words.join("; ")}.`);
  if (base !== design) notes.push("A part of your design had no replicas, so it was given one.");
  if (!cacheOk) notes.push("A new cache's hit ratio was not confirmed, so no cache was added.");
  if (!windowOk) notes.push("The completion window was not confirmed, so no queue was added.");

  // 1. workload test
  // (skipped when a CDN bills part of the egress at its own price: the transfer line alone is then not a floor)
  if (p.w.transfer && p.w.budget !== null && !p.nodes.some((n) => n.type.pricing.some((r) => r.driver === "gb_out"))) {
    const tc = systemCosts([], [], new Map(), () => { throw new Error("no edges"); }, p.w, base.profile ?? "standard").outCost;
    if (tc > p.w.budget) {
      return {
        verdict: "INFEASIBLE", proof: "workload", stoppedBy: "workload_test", candidatesChecked: 0, best: null, bestResult: null, bestStep: null, start,
        limiting: { check: "budget", figure: "total.cost.transfer", value: tc, limit: "input.budget", component: null },
        ledger, changes: [], label: "INFEASIBLE, proven",
        explanation: `Data sent out alone costs ${usd(tc)} a month, above the ${usd(p.w.budget)} budget. No design can change this.`,
        notes: [], baseline: { architecture: null, result: null, label: "baseline" }, evaluations,
      };
    }
  }

  const tried = new Set<string>();
  const sizeCand = async (step: number, round: number, source: LedgerStep["source"], muts: Mutation[], reason: string): Promise<Cand> => {
    const ap = applyAll(base, muts);
    if (!ap.ok) {
      ledger.push({ step, round, source, plan: muts.map(mutationId), sizing: "", sizerClaim: null, runId: null, totalCost: null, totalCostAlways: null, verdict: null, failedChecks: [], decision: "ILLEGAL_STEP", reason: ap.reason });
      return { step, mutations: muts, architecture: null, sizer: null, result: null, failed: [], broken: 0 };
    }
    const key = topologyKey(ap.arch);
    if (tried.has(key)) {
      ledger.push({ step, round, source, plan: muts.map(mutationId), sizing: "", sizerClaim: null, runId: null, totalCost: null, totalCostAlways: null, verdict: null, failedChecks: [], decision: "DUPLICATE_TOPOLOGY", reason: "This topology was already tried." });
      return { step, mutations: muts, architecture: null, sizer: null, result: null, failed: [], broken: 0 };
    }
    tried.add(key);
    const how = { mode: "optimise", enforceBudget: true, enforceLatency: true } as const;
    // a store that must be strongly consistent is first sized without read copies, and with them only when nothing else passes
    const primaryOnly = constraints.filter((c) => c.kind === "require_strong_consistency" && getType(ap.arch.nodes.find((n) => n.id === c.node)?.type ?? "")?.replica).map((c) => c.node);
    let sz = await finishPausing(sizing(ap.arch, primaryOnly.length ? { ...how, primaryOnly } : how), o.pause);
    evaluations += sz.evaluations;
    if (primaryOnly.length && sz.result?.verdict !== "FEASIBLE") {
      const loose = await finishPausing(sizing(ap.arch, how), o.pause);
      evaluations += loose.evaluations;
      if (loose.result?.verdict === "FEASIBLE" || !sz.result) sz = loose;
    }
    const res = sz.result;
    const failed = res ? res.checks.filter((c) => !c.passed).map((c) => c.id) : [];
    let decision: DecisionCode = "BASE";
    if (!res) decision = sz.certificate?.kind === "capacity" ? "CAPACITY_INFEASIBLE" : "NOT_FOUND";
    else if (sz.claim === "proven_infeasible" && sz.certificate?.kind === "budget") decision = "OVER_BUDGET";
    else if (sz.claim === "proven_infeasible" && sz.certificate?.kind === "latency") decision = "OVER_LATENCY";
    else if (sz.claim === "proven_infeasible" && sz.certificate?.kind === "limits") decision = "OVER_AWS_LIMIT";
    else if (sz.claim === "not_found") decision = "NOT_FOUND";
    ledger.push({
      step, round, source, plan: muts.map(mutationId),
      sizing: sz.mutations.map(mutationId).join(", "), sizerClaim: sz.claim,
      runId: res?.runId ?? null, totalCost: res?.monthlyCost.value ?? null, totalCostAlways: res?.costAlways.value ?? null,
      verdict: res?.verdict === "INVALID" ? null : (res?.verdict ?? null), failedChecks: failed, decision,
      reason: sz.certificate?.statement ?? reason,
    });
    return { step, mutations: muts, architecture: sz.architecture, sizer: sz, result: res, failed, broken: sz.architecture ? brokenBy(sz.architecture) : 0 };
  };

  // 2. candidate 0
  let step = 0;
  const c0 = await sizeCand(step++, 0, "base", [], "The base design, sized.");
  const decide = (c: Cand, anchor: Cand | null, bestFeasible: Cand | null): DecisionCode => {
    const l = ledger[ledger.length - 1];
    if (!c.result || l.decision === "CAPACITY_INFEASIBLE") return l.decision === "BASE" ? "CAPACITY_INFEASIBLE" : l.decision;
    if (c.result.verdict === "FEASIBLE") {
      if (!bestFeasible || better(c, bestFeasible)) return "KEPT_BEST";
      return c.broken > bestFeasible.broken ? "BREAKS_CONSTRAINT" : "NOT_CHEAPER";
    }
    if (!bestFeasible && (!anchor || !anchor.result || better(c, anchor))) return "KEPT_CLOSEST";
    if (l.decision !== "BASE") return l.decision;
    if (c.failed.includes("budget")) return "OVER_BUDGET";
    if (c.failed.includes("limits")) return "OVER_AWS_LIMIT";
    if (c.failed.includes("latency")) return "OVER_LATENCY";
    return "NOT_CHEAPER";
  };
  let anchor: Cand | null = null;
  let bestFeasible: Cand | null = null;
  let closest: Cand | null = null;
  if (c0.result) {
    anchor = c0;
    if (c0.result.verdict === "FEASIBLE") { bestFeasible = c0; ledger[0].decision = "KEPT_BEST"; }
    else { closest = c0; ledger[0].decision = "KEPT_CLOSEST"; }
  } else ledger[0].decision = ledger[0].decision === "BASE" ? "CAPACITY_INFEASIBLE" : ledger[0].decision;
  const cands: Cand[] = [c0];
  const lineageCaches = new Map<Cand, Set<string>>([[c0, new Set()]]);
  let stoppedBy: ArchitectResult["stoppedBy"] = "no_improving_move";
  let detCount = 0, pairCount = 0;

  // the starting design already breaks a rule because of a cache, or has a part of a kind it must not have: start from
  // the design without it
  if (brokenBy(base) > 0) for (;;) {
    const from: Architecture = anchor?.architecture ?? base, muts: Mutation[] = anchor?.mutations ?? [];
    const now = brokenBy(from), gone = new Set(unwanted(from).map((n) => n.id));
    const m = [...listCacheRemovals(from), ...listMutations(from).filter((x) => x.kind === "swap_type" && gone.has(x.node) && !ruledOut(x))].find((x) => { const ap = applyAll(from, [x]); return ap.ok && !breaksConstraint(from, x, constraints) && brokenBy(ap.arch) < now; });
    if (!m) break;
    await o.pause?.();
    const c = await sizeCand(step++, 0, "deterministic", [...muts, m], describeMutation(m, from));
    cands.push(c);
    lineageCaches.set(c, new Set());
    const d = decide(c, anchor, bestFeasible);
    ledger[ledger.length - 1].decision = d;
    if (!c.architecture) break;
    if (d === "KEPT_BEST") bestFeasible = c; else if (!bestFeasible) closest = c;
    anchor = c;
  }

  for (let round = 1; round <= maxRounds; round++) {
    const anchorArch = anchor?.architecture ?? base;
    const anchorMuts = anchor?.mutations ?? [];
    const cacheSet = anchor ? lineageCaches.get(anchor) ?? new Set<string>() : new Set<string>();
    const legal = listMutations(anchorArch).filter((m) => {
      if (m.kind === "insert_cache" && (!cacheOk || cacheSet.has(m.before))) return false;
      if (m.kind === "insert_queue" && !windowOk) return false;
      return !ruledOut(m) && !breaksConstraint(anchorArch, m, constraints);
    });
    const roundStart: Cand | null = anchor;
    let roundBest = null as Cand | null;
    const consider = (c: Cand) => {
      cands.push(c);
      const caches = new Set(cacheSet);
      for (const m of c.mutations) if (m.kind === "insert_cache") caches.add(m.before);
      lineageCaches.set(c, caches);
      const d = decide(c, roundBest ?? roundStart, bestFeasible);
      ledger[ledger.length - 1].decision = d;
      if (d === "KEPT_BEST") { bestFeasible = c; roundBest = c; }
      else if (d === "KEPT_CLOSEST") { closest = c; roundBest = c; }
    };
    let llmImproved = false;
    if (o.proposer) {
      const plans = await o.proposer({
        round, anchor: { architecture: anchorArch, result: anchor?.result ?? start, mutations: anchorMuts.map(mutationId) },
        legal: legal.filter((m) => open(anchorArch, m)).slice(0, 30).map((m) => ({ id: mutationId(m), description: describeMutation(m, anchorArch) })),
        digest: ledger.map((l) => ({ mutations: l.plan, decision: l.decision, totalCost: l.totalCost })), constraints,
      }).catch(() => null);
      for (const plan of (plans ?? []).slice(0, 3)) {
        const ms = plan.mutations.slice(0, 4).map(parseMutationId);
        const legalIds = new Set(legal.map(mutationId));
        if (ms.some((m) => !m) || plan.mutations.length > 4) {
          ledger.push({ step: step++, round, source: "llm", plan: plan.mutations, sizing: "", sizerClaim: null, runId: null, totalCost: null, totalCostAlways: null, verdict: null, failedChecks: [], decision: "ILLEGAL_STEP", reason: "The plan named a change that is not on the list." });
          continue;
        }
        const refused = ms.find((m) => !open(anchorArch, m!));
        if (refused) {
          ledger.push({ step: step++, round, source: "llm", plan: plan.mutations, sizing: "", sizerClaim: null, runId: null, totalCost: null, totalCostAlways: null, verdict: null, failedChecks: [], decision: "ILLEGAL_STEP", reason: "The plan adds a component that was ruled out, or has a load balancer write to a queue." });
          continue;
        }
        const broken = ms.map((m) => breaksConstraint(anchorArch, m!, constraints)).find(Boolean);
        if (broken) {
          ledger.push({ step: step++, round, source: "llm", plan: plan.mutations, sizing: "", sizerClaim: null, runId: null, totalCost: null, totalCostAlways: null, verdict: null, failedChecks: [], decision: "BREAKS_CONSTRAINT", reason: `Breaks ${broken.kind} on ${broken.node}.` });
          continue;
        }
        if (!legalIds.has(mutationId(ms[0]!))) {
          ledger.push({ step: step++, round, source: "llm", plan: plan.mutations, sizing: "", sizerClaim: null, runId: null, totalCost: null, totalCostAlways: null, verdict: null, failedChecks: [], decision: "ILLEGAL_STEP", reason: "The first change is not legal on the anchor." });
          continue;
        }
        await o.pause?.();
        const before: Cand | null = roundBest;
        const cand = await sizeCand(step++, round, "llm", [...anchorMuts, ...(ms as Mutation[])], plan.reason ?? "Proposed by the LLM.");
        // score the plan's direction predictions against the engine (anchor → sized candidate)
        const preds = plan.predictions ?? [];
        const anchorRes = anchor?.result ?? start;
        if (preds.length && cand.result && anchorRes) {
          let confirmed = 0;
          for (const pr of preds) {
            const x = anchorRes.figures[pr.figure]?.value, y = cand.result.figures[pr.figure]?.value;
            if (typeof x !== "number" || typeof y !== "number") continue;
            const actual = Math.abs(y - x) <= 0.005 ? "same" : y > x ? "up" : "down";
            if (actual === pr.direction) confirmed++;
          }
          const row = ledger[ledger.length - 1];
          if (row && row.step === cand.step) row.predictions = { total: preds.length, confirmed };
        }
        consider(cand);
        if (roundBest !== before) llmImproved = true;
      }
    }
    if (!llmImproved) {
      for (const m of legal) {
        if (detCount >= maxCand) { stoppedBy = "candidate_limit"; break; }
        if (evaluations >= maxEval) { stoppedBy = "evaluation_limit"; break; }
        detCount++;
        await o.pause?.();
        // sized and shown like the others, but never chosen
        if (!open(anchorArch, m)) {
          await sizeCand(step++, round, "deterministic", [...anchorMuts, m], describeMutation(m, anchorArch));
          Object.assign(ledger[ledger.length - 1], { decision: "ILLEGAL_STEP", reason: "Not proposed: a load balancer cannot write to a queue, only pass a request on to a service." });
          continue;
        }
        consider(await sizeCand(step++, round, "deterministic", [...anchorMuts, m], describeMutation(m, anchorArch)));
      }
    }
    if (stoppedBy === "candidate_limit" || stoppedBy === "evaluation_limit") break;
    // One more change on top of the designs this round has tried. Always: another type for a part the change has just added,
    // since a queue alone may cost more and the broker in its place less. When nothing has helped yet: any other change.
    const known = new Set(anchorArch.nodes.map((n) => n.id));
    const goFurther = async (onlyNewParts: boolean) => {
      const seeds = cands.filter((c) => c.architecture && c.result && c.mutations.length > anchorMuts.length && c.mutations.length <= anchorMuts.length + (onlyNewParts ? 1 : 2) && anchorMuts.every((m, i) => c.mutations[i] === m)).sort((a, b) => (better(a, b) ? -1 : 1));
      const next: { c: Cand; m: Mutation }[] = [];
      for (const c of seeds) {
        await o.pause?.();
        const caches = new Set([...cacheSet, ...c.mutations.flatMap((m) => (m.kind === "insert_cache" ? [m.before] : []))]);
        next.push(...listMutations(c.architecture!).filter((m) => open(c.architecture!, m) && (!onlyNewParts || (m.kind === "swap_type" && !known.has(m.node))) && !(m.kind === "insert_cache" && (!cacheOk || caches.has(m.before))) && !(m.kind === "insert_queue" && !windowOk) && !breaksConstraint(c.architecture!, m, constraints)).map((m) => ({ c, m })));
      }
      let looked = 0;
      for (const { c, m } of next) {
        if (++looked % 20 === 0) await o.pause?.(); // most are designs already tried, which are passed over without a sizing
        if (pairCount >= MAX_PAIRS || evaluations >= maxEval) break;
        const muts = [...c.mutations, m], ap = applyAll(base, muts);
        if (!ap.ok || tried.has(topologyKey(ap.arch))) continue;
        pairCount++;
        await o.pause?.();
        consider(await sizeCand(step++, round, "deterministic", muts, describeMutation(m, c.architecture!)));
      }
    };
    await goFurther(true);
    if (!roundBest) await goFurther(false);
    if (!roundBest) { stoppedBy = "no_improving_move"; break; }
    anchor = roundBest;
    if (round === maxRounds) stoppedBy = "round_limit";
  }

  // Last, the other way round: does a design pass, or cost less, with a cache taken out? Asked of the starting design and
  // of the best designs found, those that miss a limit included: the best one without a cache need not come from the best
  // one with it, and on a small budget the cache can be what breaks it. Then one more change on the best of the results.
  const inOrder = (list: Cand[]) => [...list].sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
  const late = async (from: Cand, m: Mutation): Promise<Cand | null> => {
    if (evaluations >= maxEval || breaksConstraint(from.architecture!, m, constraints)) return null;
    const muts = [...from.mutations, m], ap = applyAll(base, muts);
    if (!ap.ok || tried.has(topologyKey(ap.arch))) return null;
    pairCount++;
    await o.pause?.();
    const c = await sizeCand(step++, maxRounds, "deterministic", muts, describeMutation(m, from.architecture!));
    cands.push(c);
    const d = ledger[ledger.length - 1].decision = decide(c, closest, bestFeasible);
    if (d === "KEPT_BEST") bestFeasible = c; else if (d === "KEPT_CLOSEST" && c.architecture) closest = c;
    return c;
  };
  const without: Cand[] = [];
  for (const from of [c0, ...inOrder(cands.filter((c) => c !== c0 && c.result)).slice(0, 10)]) for (const m of from.architecture && !said?.resizeOnly ? listCacheRemovals(from.architecture) : []) {
    if (without.length >= 20) break;
    const c = await late(from, m);
    if (c) without.push(c);
  }
  let after = 0;
  for (const from of inOrder(without.filter((c) => c.result)).slice(0, 3)) for (const m of listMutations(from.architecture!)) {
    if (after >= 30) break;
    if (m.kind === "insert_cache" || (m.kind === "insert_queue" && !windowOk) || !open(from.architecture!, m)) continue;
    if (await late(from, m)) after++;
  }

  const best: Cand | null = bestFeasible ?? closest;
  // the count of the one-change search, and the two-change tries next to it
  const candidatesChecked = ledger.length - pairCount;
  const sizedCount = designsTried(ledger), checked = `${sizedCount} design${sizedCount === 1 ? "" : "s"}`; // what every screen, report and document counts
  const feasible = !!bestFeasible;
  const changes = best ? describeSteps(base, best.mutations) : [];
  let limiting: ArchitectResult["limiting"];
  let explanation: string;
  // what is proven and what is not: each layout tried, at every size; never every layout there could be
  const layouts = ledger.filter((l) => l.sizerClaim || l.decision === "CAPACITY_INFEASIBLE");
  const proof = layouts.length > 0 && layouts.every((l) => l.sizerClaim === "proven_infeasible" || l.decision === "CAPACITY_INFEASIBLE")
    ? `Each of the ${designsTried(layouts)} layouts tried is proven to miss a limit at every size. This is not a proof for layouts that were not tried.` : "This is not a proof.";
  const fastest = cands.filter((c) => c.sizer?.fastestMs !== undefined).sort((a, b) => a.sizer!.fastestMs! - b.sizer!.fastestMs! || a.step - b.step)[0];
  const tooSlow = fastest && p.w.maxLatency !== null && cands.every((c) => !c.sizer?.result || c.sizer.fastestMs !== undefined)
    ? ` No layout tried can meet the ${p.w.maxLatency.toLocaleString("en-US")} ms limit: the fastest is ${fastest.mutations.length ? describeSteps(base, fastest.mutations).join("; ") : "the base design"}, at ${fastest.sizer!.fastestMs!.toLocaleString("en-US")} ms with its fastest sizes.` : "";
  if (feasible) {
    const r = best!.result!;
    const unmet = brokenBy(best!.architecture!) > 0;
    const plain = changes.length && c0.result?.verdict === "FEASIBLE" && c0.broken <= best!.broken ? ` With no change of components, the cheapest sizes that pass cost ${usd(c0.result.monthlyCost.value as number)}${planningCost(c0.result) !== c0.result.monthlyCost.value ? `, or ${usd(planningCost(c0.result) as number)} with the peak capacity they need kept all month` : ""}.` : "";
    const time = r.latency.mean.value !== null ? ` Its slowest route takes ${r.latency.mean.value.toLocaleString("en-US")} ms on average.` : "";
    explanation = `Best found${unmet ? ", but a rule you set is not met" : ""}. ${checked} checked. ${changes.length ? `Changes: ${changes.join("; ")}.` : "The base design, sized, is the cheapest found."} Total cost ${usd((r.monthlyCost.value as number))} a month.${time}${plain}`;
  } else if (best?.result && !best.result.checks.some((c) => !c.passed)) {
    // every check passes but requireN1 is on and the design is not RESILIENT: there is no failed check to name
    const r = best.result;
    const spof = r.reliability.spofNodeIds[0] ?? null;
    limiting = { check: "capacity", figure: "reliability.resilient", value: null, limit: null, component: spof };
    explanation = `INFEASIBLE. No feasible design found in ${checked}. ${proof}${tooSlow} Closest: ${best.mutations.length ? changes.join("; ") : "the base design"} at ${usd((r.monthlyCost.value as number))} passes every check but is not RESILIENT, which requireN1 needs. ${r.reliability.resilienceNotes[0] ?? ""}`.trim();
  } else if (best?.result) {
    const r = best.result;
    const first = CHECK_ORDER.map((id) => r.checks.find((c) => c.id === id)!).find((c) => c && !c.passed)!;
    let component: string | null = first.limiting?.nodeId ?? null;
    let componentValue: number | null = null;
    if (first.id === "budget") {
      const costliest = [...r.nodes].sort((a, b) => (b.monthlyCost.value ?? 0) - (a.monthlyCost.value ?? 0) || cmpStr(a.nodeId, b.nodeId))[0];
      component = costliest?.nodeId ?? null;
      componentValue = costliest?.monthlyCost.value ?? null;
    }
    // latency: name the slowest part on the worst path, so the reader knows where the time goes
    const slowest = first.id === "latency"
      ? r.latency.criticalPath.map((id) => r.nodes.find((n) => n.nodeId === id)).filter((n): n is NonNullable<typeof n> => n?.latency?.value != null)
        .sort((a, b) => (b.latency!.value as number) - (a.latency!.value as number) || cmpStr(a.nodeId, b.nodeId))[0]
      : undefined;
    if (slowest) { component = slowest.nodeId; componentValue = slowest.latency!.value as number; }
    limiting = { check: first.id, figure: first.limiting?.figure ?? "", value: first.limiting?.value ?? null, limit: first.id === "budget" ? "input.budget" : first.id === "latency" ? "input.max_latency" : first.id === "capacity" ? "input.target_utilisation" : first.id === "limits" ? `${first.limiting?.figure}.max` : "input.completion_window", component,
      componentFigure: component ? (first.id === "budget" ? `node.${component}.cost` : slowest ? `node.${component}.latency` : first.limiting?.figure) : undefined, componentValue };
    const over = first.id === "budget" && p.w.budget !== null ? ` which is ${usd(((r.monthlyCost.value as number) - p.w.budget))} over the ${usd(p.w.budget)} budget` : "";
    const late = first.id === "latency" && r.latency.mean.value !== null && p.w.maxLatency !== null
      ? ` ${{ mean: "Its worst path takes", p95: "The 95th percentile of its worst path is", p99: "The 99th percentile of its worst path is" }[p.w.latencyStat]} ${(first.limiting?.value ?? r.latency.mean.value).toLocaleString("en-US")} ms against the ${p.w.maxLatency.toLocaleString("en-US")} ms limit${slowest ? `; the slowest component on it is ${slowest.label} (${slowest.nodeId}) at ${(slowest.latency!.value as number).toLocaleString("en-US")} ms` : ""}.` : "";
    // "closest" is the spec's ranking (fewest failed checks, then cost), which can be a dear design: also name the
    // cheapest one that was sized, when it costs less, with what it fails
    const cheap = cands.filter((c) => c.result?.monthlyCost.value != null && c !== best).sort((a, b) => (a.result!.monthlyCost.value as number) - (b.result!.monthlyCost.value as number) || a.step - b.step)[0];
    const nearMiss = cheap && (cheap.result!.monthlyCost.value as number) < (r.monthlyCost.value as number) && cheap.failed.length
      ? ` The cheapest design sized was ${cheap.mutations.length ? describeSteps(base, cheap.mutations).join("; ") : "the base design"} at ${usd(cheap.result!.monthlyCost.value as number)}, which fails ${cheap.failed.join(" and ")}.` : "";
    explanation = `INFEASIBLE. No feasible design found in ${checked}. ${proof}${tooSlow} Closest: ${best.mutations.length ? changes.join("; ") : "the base design"} at ${usd((r.monthlyCost.value as number))}${over}.${component && first.id === "budget" ? ` Its largest cost is ${component} at ${usd((componentValue ?? 0))}.` : ""}${late}${nearMiss}`;
  } else {
    const cert = c0.sizer?.certificate;
    limiting = { check: "capacity", figure: cert?.figure ?? "", value: null, limit: "input.target_utilisation", component: cert?.node ?? null };
    explanation = `INFEASIBLE. No feasible design found in ${checked}. ${proof}${tooSlow} ${cert?.statement ?? ""}`.trim();
  }
  // a constraint the design broke from the start is not one that the changes kept
  if (best?.architecture) for (const c of constraints) {
    const still = violates(best.architecture, c), was = violates(base, c);
    if (was && !still) notes.push(`The design you started from did not keep ${CONSTRAINT_WORDS[c.kind]}: ${was}. This one does.`);
    const loose = was && !still && feasible ? cands.filter((x) => x.result?.verdict === "FEASIBLE" && x.architecture && violates(x.architecture, c)).sort((x, y) => (better({ ...x, broken: 0 }, { ...y, broken: 0 }) ? -1 : 1))[0]?.result?.monthlyCost.value : undefined;
    if (loose != null && loose < (best.result!.monthlyCost.value as number)) notes.push(`Without that rule the cheapest design found costs ${usd(loose)}.`);
    if (still) notes.push(`Not met: ${CONSTRAINT_WORDS[c.kind]}. ${still}${was === still ? ", as in the design you started from" : ""}.`);
  }
  if (best?.architecture) {
    const left = unwanted(best.architecture), names = (l: Architecture["nodes"]) => l.map((n) => n.label || n.id).join(", ");
    const gone = unwanted(base).filter((n) => !left.some((x) => x.id === n.id));
    if (gone.length) notes.push(`${names(gone)} ${gone.length > 1 ? "were" : "was"} taken out or replaced, because your requirement rules that kind of component out.`);
    if (left.length) notes.push(`Not met: your requirement rules out ${[...new Set(left.map((n) => getType(n.type)!.label))].join(", ")}, but ${names(left)} ${left.length > 1 ? "are" : "is"} in the design you started from and no change here takes ${left.length > 1 ? "them" : "it"} out.`);
  }
  // the total counts the extra copies only while a peak lasts, which can hide that the fewer copies between peaks are too slow
  if (feasible) for (const i of best!.result!.issues) if (i.code === "SLOW_BETWEEN_PEAKS") notes.push(`${i.message} Plan for ${usd(best!.result!.costAlways.value as number)} a month, the price with those replicas kept all month${p.w.budget !== null && (best!.result!.costAlways.value as number) > p.w.budget ? `: that is over the budget of ${usd(p.w.budget)}` : ""}. Designs are compared by that price.`);
  if (feasible && best) {
    const low = cands.filter((c) => c !== best && c.result?.verdict === "FEASIBLE" && c.broken <= best.broken && (c.result.monthlyCost.value ?? Infinity) < (best.result!.monthlyCost.value ?? 0)).sort((a, b) => a.result!.monthlyCost.value! - b.result!.monthlyCost.value! || a.step - b.step)[0];
    if (low) notes.push(`A design with a lower total, ${usd(low.result!.monthlyCost.value!)}, was passed over (${low.mutations.length ? describeSteps(base, low.mutations.filter((m) => m.kind !== "set_tier" && m.kind !== "set_replicas")).join("; ") || "other sizes" : "the design you started from"}): between peaks it would miss the latency limit, and with its peak capacity kept all month it costs ${usd(planningCost(low.result!)!)}.`);
  }
  // a constraint covers its own node and the edges that touch it (spec), so a queue further upstream is legal: say
  // what it does to a store the user marked as strongly consistent
  if (best?.architecture) for (const c of constraints) {
    if (c.kind !== "require_strong_consistency") continue;
    const q = addedQueueUpstream(base, best.architecture, c.node);
    const store = best.architecture.nodes.find((n) => n.id === c.node);
    if (store && store.tier.replicas > 1 && getType(store.type)?.replica && !violates(best.architecture, c)) notes.push(`The second replica of ${store.label || c.node} is there to take over: send every read that must be current to the primary, which carries the load alone.`);
    if (q) notes.push(`${q} was added ahead of ${c.node}, so writes reach it later: ${c.node} itself stays strongly consistent, but a caller is answered before its write is stored. Require a synchronous response on ${c.node} to rule this out.`);
  }
  // nothing passes under the rules: say whether one of them is what stands in the way
  if (!feasible && (constraints.length || refuse.length)) {
    const free = await runArchitect(base, { ...o, constraints: [], refuse: [], requirement: undefined, proposer: undefined });
    if (free.verdict === "FEASIBLE" && free.best && free.bestStep !== null) {
      const muts = (free.ledger.find((l) => l.step === free.bestStep)?.plan ?? []).map(parseMutationId).filter((m): m is Mutation => m !== null);
      const inWay = new Set<string>();
      let cur = base;
      for (const m of muts) {
        for (const c of constraints) if (breaksConstraint(cur, m, [c])) inWay.add(`${CONSTRAINT_WORDS[c.kind]}${c.kind === "keep_component" ? "" : " for"} ${base.nodes.find((n) => n.id === c.node)?.label || c.node}`);
        const t = typeAdded(m);
        if (t && refuse.includes(t)) inWay.add(`no ${getType(t)?.label ?? t}`);
        const ap = applyAll(cur, [m]);
        if (ap.ok) cur = ap.arch;
      }
      if (inWay.size) notes.push(`Blocked by a rule: ${[...inWay].join("; ")}. Without ${inWay.size > 1 ? "those rules" : "that rule"} a design passes at ${usd(free.bestResult!.monthlyCost.value as number)} a month: ${free.changes.join("; ")}.`);
    }
  }
  if (notes.length) explanation += " " + notes.join(" ");
  return {
    verdict: feasible ? "FEASIBLE" : "INFEASIBLE", proof: "none", stoppedBy, candidatesChecked, ...(pairCount ? { pairsChecked: pairCount } : {}),
    best: best?.architecture ?? null, bestResult: best?.result ?? null, bestStep: best?.step ?? null, start, limiting, ledger, changes,
    label: o.proposer ? "llm" : "baseline", explanation, notes,
    baseline: { architecture: c0.architecture, result: c0.result, label: "candidate 0: the base design, sized" }, evaluations,
  };
}

/** The Architect with the deterministic proposer. */
