// The Advisor's answer without a model: code reads the question, builds each option it names, sizes them all the same
// way and writes the comparison. Its text goes through the same gate as a model's.
import { type AskedSurge, COST_QUESTION, FAIR_QUESTION, FIRST_QUESTION, HEADROOM_QUESTION, NEED_QUESTION, RATE_QUESTION, UNIT_PRICE_QUESTION, LOSS_QUESTION, PASS_QUESTION, SERVERLESS_STORE, SHAPE_QUESTION, SLOW_QUESTION, STATUS_QUESTION, surgeSteps, ASKED_TIER, BIGGER_OR_MORE, SWAP_VERB, SWAP_WORDS, askedCopies, askedHitRatio, askedSurge, kindsNamed, namedNodes, needsConsistency, needsResilience, notPriced, swapPair } from "./question";
import { breathe } from "./turn";
import { Workspace, busiestParts, cheapestFeasible, cheapestWords, planOverBudget, compareTokens, proseLabel, tradeoffs } from "./workspace";
import { AT_RISK_UTILISATION, grownPeak, isCheaper, cheaperThanAll, costsMoreKept, smallSaving, cheapestChange, cheapestOneWayWork, cheapestReplicasWork, planningCost, finishPausing, highestPeak, consistentSteps, describeSteps, describeMutation, mutationId, refusedParts, givesUpConsistency, listCacheRemovals, queueOptionsWork, runEngine, runStepsWork, runSteps, staleParts, typeAdded, sizing, sizeEveryOverloadedWork, type SizingNote, tierName, resolveTier, multipleInWords } from "@systemcraft/engine";
import { getType } from "@systemcraft/knowledge";
import type { EngineResult, Mutation, ScenarioRequest, ScenarioStep } from "@systemcraft/shared";

/** Which options meet the stated limits, in words (the figures stay in the tables). */
export function constraintsLine(ws: Workspace, options: string[]): string | null {
  const parts: string[] = [];
  for (const id of ["budget", "latency"] as const) {
    const label = id === "budget" ? "the budget" : "the latency limit";
    const states = options.map((o) => ws.runs.get(o)!.result.checks.find((c) => c.id === id));
    if (states.every((c) => !c || c.state === "NOT_APPLICABLE")) continue;
    const failing = options.filter((_, i) => states[i] && !states[i]!.passed && states[i]!.state !== "NOT_APPLICABLE").map((o) => `**${proseLabel(ws, o)}**`);
    parts.push(failing.length ? `${failing.join(" and ")} ${failing.length > 1 ? "break" : "breaks"} ${label}` : `${options.length > 1 ? "Every option" : "It"} stays within ${label}`);
  }
  for (const [id, what] of [["capacity", "cannot carry the load"], ["drain", "cannot clear its backlog in time"]] as const) {
    const failing = options.filter((o) => ws.runs.get(o)!.result.checks.some((c) => c.id === id && !c.passed)).map((o) => `**${proseLabel(ws, o)}**`);
    if (failing.length) parts.unshift(`${failing.join(" and ")} ${what}`);
  }
  const fragile = options.filter((o) => { const r = ws.runs.get(o)!; return r.arch.constraints.requireN1 && r.result.reliability.resilient !== true; }).map((o) => `**${proseLabel(ws, o)}**`);
  if (fragile.length) parts.push(`${fragile.join(" and ")} cannot lose a replica and still carry the load`);
  return parts.length ? `**Constraints:** ${parts.join(". ")}.` : null;
}

/** The figure the latency limit is held against: the mean of the worst path, or the percentile the design names. */
function limited(ws: Workspace, alias: string): { figure: string; what: string | null } {
  const run = ws.runs.get(alias)!, stat = run.arch.constraints.latencyStat, figure = `path.worst.${stat}`;
  return (stat === "p95" || stat === "p99") && run.result.figures[figure] ? { figure, what: stat === "p95" ? "95th percentile" : "99th percentile" } : { figure: "path.worst.latency", what: null };
}

/** A run's worst path in prose: a path with an overloaded part has no time to cite. */
export function pathPhrase(ws: Workspace, alias: string): string {
  const run = ws.runs.get(alias)!, state = run.result.latency.mean.state ?? "OK";
  const { figure, what } = limited(ws, alias);
  if (state === "OK" && what) return `the ${what} of its worst path is {{${ws.figureHandle(alias, figure)}}} (the mean is {{${ws.figureHandle(alias, "path.worst.latency")}}})`;
  return state === "SATURATED" ? "its worst path is overloaded, so requests wait without end" : state === "NOT_APPLICABLE" ? "no component is on the path of a request" : `its worst path takes {{${ws.figureHandle(alias, "path.worst.latency")}}}`;
}

export async function templateAdvisor(ws: Workspace, question: string): Promise<{ markdown: string; options: string[] | null; recommended: string | null }> {
  if (!ws.base.nodes.length) return { markdown: "The design is empty, so there is nothing to assess yet. Add components on the canvas, or describe your system under New design.", options: null, recommended: null };
  // a part the question rules out is not one it asks for
  const refused = refusedParts(needsResilience(question).rest), q = refused.rest.replace(SERVERLESS_STORE, " ").toLowerCase();
  const asked = askedSurge(refused.rest, ws.base);
  ws.keepConsistent = needsConsistency(refused.rest);
  ws.question = refused.rest;
  const answer = await answerTemplate(ws, question, q, asked && !asked.within && !asked.steady ? asked.level : null, !!asked?.within, asked?.steady ?? null, asked?.lasts);
  const lead = trafficRead(ws, asked);
  // a kind of part the question names that no design compared here has: said, not passed over
  const kinds = new Set([...ws.runs.values()].flatMap((r) => r.arch.nodes.map((n) => getType(n.type)?.id)));
  const missing = kindsNamed(refused.rest).filter((t) => !kinds.has(t.id));
  const absent = missing.length ? `Not compared: this design has no ${missing.map((t) => t.label).join(" or ")}, and I can only compare a cache, a queue, read replicas and swaps by myself. Add ${missing.length > 1 ? "them" : "it"} on the canvas and ask again to see what changes.` : null;
  const cannot = notPriced(refused.rest), leads = [absent, cannot.length ? `Not compared, because the engine has no price or model for it here: ${cannot.join(", ")}.` : null, lead].filter(Boolean);
  const done = leads.length ? { ...answer, markdown: `${leads.join("\n\n")}\n\n${answer.markdown}` } : answer;
  if (!refused.types.length) return done;
  const names = refused.types.map((t) => getType(t)?.label ?? t);
  const there = ws.base.nodes.filter((n) => refused.absent.includes(getType(n.type)?.id ?? ""));
  const stays = there.length ? ` The design has ${there.map((n) => `{{node:${n.id}}}`).join(", ")} already, which ${there.length > 1 ? "stay" : "stays"} in what follows: the Architect (Optimize, then Find the lowest-cost design) takes such a component out when the rule is written there.` : "";
  return { ...done, markdown: `Left out, because the question rules ${names.length > 1 ? "them" : "it"} out: ${names.join(", ")}.${stays}\n\n${done.markdown}` };
}

/** How the traffic in the question was read, when it is not simply a multiple of normal traffic. */
function trafficRead(ws: Workspace, asked: AskedSurge | null): string | null {
  if (!asked) return null;
  const now = ws.figureHandle("base", "input.peak_multiplier"), rps = ws.figureHandle("base", "input.rps");
  if (asked.steady) {
    const grown = [...ws.runs.values()].find((r) => r.alias !== "base" && r.arch.workload.rps === asked.steady);
    return grown ? `Read as traffic that stays: normal traffic goes from {{${rps}}} to {{${ws.figureHandle(grown.alias, "input.rps")}}}${(ws.base.workload.peakMultiplier ?? 1) > 1 ? `, with peaks of {{${now}}} that` : ""}, so the bill is for it all month. Ask about a surge for a peak that passes.` : null;
  }
  const length = asked.lasts && [...ws.runs.values()].some((r) => r.alias !== "base" && r.arch.workload.peakDurationMin === asked.lasts!.minutes) ? `The length ${asked.lasts.perMonth ? "and the number of peaks you give are" : "you give for the peak is"} used in the bill.` : null;
  if (length && !asked.ofPeak && !asked.within && !RATE_QUESTION.test(ws.question)) return length;
  if (!asked.ofPeak && !asked.within) {
    const run = RATE_QUESTION.test(ws.question) ? [...ws.runs.values()].find((r) => r.alias !== "base" && r.result.figures["input.peak_multiplier"]?.value === asked.level) : undefined;
    return run ? `Read as a peak of that rate, on top of a normal {{${rps}}}: the extra capacity is billed only while a peak lasts. If the rate is there all day, ask about it as normal traffic.` : null;
  }
  if (asked.within) return `The design already plans for a peak of {{${now}}} its normal {{${rps}}}, and what you ask about is no more than that, so the figures below are for that peak. To see it grow further, name a higher multiple or rate.`;
  const run = [...ws.runs.values()].find((r) => r.alias !== "base" && r.result.figures["input.peak_multiplier"]?.value === asked.level);
  return `Today's peak is already {{${now}}} normal traffic, so growth is counted from that peak${run ? `, to {{${ws.figureHandle(run.alias, "input.peak_multiplier")}}} normal traffic` : ""}.`;
}

export async function answerTemplate(ws: Workspace, question: string, q: string, level: number | null, answered = false, steady: number | null = null, lasts?: AskedSurge["lasts"]): Promise<{ markdown: string; options: string[] | null; recommended: string | null }> {
  ws.asksSpeed = /\b(?:faster|fastest|quicker|quickest|slower)\b/.test(q);
  // the level the question names; "a surge" with no number means 3× today's peak, and the labels say so
  const k = level ?? (q.includes("surge") && !answered ? grownPeak(ws.base) : 0);
  const surge: ScenarioStep[] = steady !== null ? [{ kind: "mutation", id: `set_workload:rps:${steady}` }] : k > 1 ? surgeSteps(k, lasts) : [];
  const atSurge = surge.length ? `sized for ${trafficName(surge)}` : "";
  const costOf = (id: string) => ws.runs.get("base")!.result.nodes.find((n) => n.nodeId === id)?.monthlyCost.value ?? 0;
  const rels = ws.base.nodes.filter((n) => !!getType(n.type)?.replica);
  // the database the question names, otherwise the costliest one
  const rel = namedNodes(rels, q)[0] ?? [...rels].sort((x, y) => costOf(y.id) - costOf(x.id) || (x.id < y.id ? -1 : 1))[0];
  const add = async (label: string, steps: ScenarioStep[], sizing: ScenarioRequest["sizing"] = "optimise", from = ws.base, prior: Mutation[] = []) => {
    await breathe(); // one scenario at a time, so that the server can answer others between two
    const r = await finishPausing(runStepsWork(from, steps, sizing, undefined, ws.keepConsistent), breathe);
    if (r.error) return null;
    const a = ws.alias();
    // a run the Sizer changed says so: "The current design" is only ever the design as it stands 
    const resized = sizing !== "none" && r.mutations.some((m) => m.kind === "set_tier" || m.kind === "set_replicas");
    await ws.run(a, `${label}${resized ? (atSurge ? `, ${atSurge}` : ", at the cheapest sizes") : ""}`, r.arch, [...prior, ...r.mutations]);
    return a;
  };
  type Other = { label: string; steps: ScenarioStep[] };
  let other: Other | null = null;
  let replica = false;
  let note: string | null = null;
  const change = (label: string, m: Mutation | string): Other => ({ label, steps: [...surge, { kind: "mutation", id: typeof m === "string" ? m : mutationId(m) }] });
  /** the buffers a question names: "Kafka or SQS?" asks for both */
  const buffers = SWAP_WORDS.filter((w) => getType(w.type)?.trait === "buffer" && w.re.test(q)).map((w) => w.type);
  const queueWrites = async (kind?: string): Promise<Other | null> => {
    // in front of the part the question names, else of the database it is about, else of any store that takes writes
    const all0 = ws.changes().filter((x) => x.kind === "insert_queue"), into = (ok: (id: string) => boolean) => all0.filter((x) => ok(x.edge.split("~")[1]));
    const toRel = rel ? into((id) => id === rel.id) : [], toStore = into((id) => getType(ws.base.nodes.find((n) => n.id === id)?.type ?? "")?.role === "datastore");
    const m = pickNode(ws, q, namedNodes(ws.base.nodes, q).length ? all0 : toRel.length ? toRel : toStore.length ? toStore : all0);
    if (!m) return null;
    // the managed queue and the broker are priced alike, and the cheaper one that passes is shown, unless one was named
    const all = (await finishPausing(queueOptionsWork(ws.base, m, surge), breathe)).filter((o) => !ws.isBanned(o.type)), named = kind ? all.find((o) => o.type === kind) : all.find((o) => buffers.includes(o.type));
    const o = kind ? named : named ?? all[0];
    return o ? { label: o.label, steps: o.steps } : null;
  };
  // the same parts at their cheapest sizes stand beside every change of parts, so that a saving which smaller sizes
  // alone would give is never credited to the change
  const sameParts = async () => (surge.length ? await add("Keep the design", surge) : await add("The same components", []));
  // "a cache or a read replica?" names several options: each is built, and one that cannot be is named
  const of = (type: string) => ws.base.nodes.find((n) => getType(n.type)?.id === type);
  // "Kafka or SQS for the events?", with one of them in the design: the question is whether to swap it for the other
  const buffer = ws.base.nodes.find((n) => getType(n.type)?.trait === "buffer"), otherKind = buffer && buffers.find((b) => b !== getType(buffer.type)!.id && !of(b));
  const asksPair = swapPair(q, ws.base.nodes), adds = /\b(?:add(?:ing)?|put(?:ting)?|in\s+front|ahead\s+of|another|second|extra)\b/.test(q);
  const pair = asksPair ?? (buffer && otherKind && !adds ? { from: getType(buffer.type)!.id, to: otherKind, replaces: false } : null);
  if (pair && !of(pair.from) && (pair.replaces || of(pair.to))) {
    const uses = of(pair.to), what = getType(pair.from)!.label;
    return { markdown: `This design has no ${what}, so there is nothing to replace.${uses ? ` It already uses a ${getType(pair.to)!.label}: {{node:${uses.id}}}.` : ` To price a ${getType(pair.to)!.label}, ask about adding or moving to one.`} ${statusLine(ws)}`, options: null, recommended: null };
  }
  // "Kafka or SQS in front of the database?": the same queue as each kind that is named
  if (!buffers.some((b) => of(b)) && buffers.length > 1) {
    const kinds: Other[] = [];
    for (const b of buffers) { const o = await queueWrites(b); if (o) kinds.push(o); }
    if (kinds.length > 1) {
      const kept = await sameParts(), options = surge.length ? [kept] : ["base", kept];
      for (const o of kinds) options.push(await add(o.label, o.steps));
      const done = await finishTemplate(ws, [...new Set(options)].filter(Boolean) as string[]);
      return { ...done, markdown: `A queue lets the caller go on before the work is stored, so it suits work that may wait: a read straight afterwards may not see it yet. Both kinds are priced at the same place.\n\n${done.markdown}` };
    }
  }
  if (/\bec2\b|\bvirtual\s+machines?\b|\bvms?\b/.test(q) && !ws.base.nodes.some((n) => /virtual/i.test(getType(n.type)?.label ?? "")))
    return { markdown: `Not compared: how much work a virtual machine takes depends on what runs on it, so the engine has no capacity for one until you give it your own measurement. To compare, add a virtual machine from the components list and set its capacity. ${statusLine(ws)}`, options: null, recommended: null };
  if (SHAPE_QUESTION.test(q)) { const both = await scaleUpOrOut(ws, surge, partsAsked(ws, q)); if (both) return both; }
  // "one bigger database or more API servers?": each part its own way, beside the design at its cheapest sizes
  if (BIGGER_OR_MORE.test(q)) {
    const halves = q.split(/\b(?:or|vs\.?|versus|against|than)\b/), at = (re: RegExp) => { const h = halves.find((x) => re.test(x)); return h ? partsAsked(ws, h)[0] : undefined; };
    const up = at(/\b(?:bigger|larger|beefier|upgrad\w+)\b/), out = at(/\b(?:more|extra|additional|several|another)\b/);
    if (up && out && up !== out) {
      const kept = await sameParts(), from = kept ? ws.runs.get(kept)! : null, options: string[] = [], left: string[] = [];
      if (from) for (const [part, way] of [[up, "bigger"], [out, "more"]] as const) {
        const now = ws.base.nodes.find((n) => n.id === part)!.tier, steps = await finishPausing(cheapestOneWayWork(from.arch, part, way, now), breathe), r = steps && runSteps(from.arch, steps, "none");
        if (!r || r.error) { left.push(`${way === "bigger" ? "a larger instance" : "more replicas"} for {{node:${part}}}, because it does not pass every check at any size`); continue; }
        const a = ws.alias();
        await ws.run(a, `${way === "bigger" ? "A larger instance" : "More replicas"}${otherSize(r.arch, part, now.instanceSize, way)} for ${nameOf(ws, part)}${surge.length ? `, ${atSurge}` : ", the rest at its cheapest sizes"}`, r.arch, [...from.mutations, ...r.mutations]);
        options.push(a);
      }
      if (options.length) {
        const done = await finishTemplate(ws, [...(surge.length ? [] : ["base"]), kept!, ...options]);
        return { ...done, markdown: `${left.length ? `Not compared: ${left.join("; ")}. ` : ""}Each option gives room to one component and leaves the others as they are.\n\n${done.markdown}` };
      }
    }
  }
  const whatIf = await whatIfAnswer(ws, q, surge);
  if (whatIf) return whatIf;
  const several = pair && of(pair.from) ? [] : askedOptions(ws, q, !!rel);
  if (several.length > 1) {
    const kept = await sameParts();
    const options = surge.length ? [kept] : ["base", kept];
    const left: string[] = [];
    const built: ScenarioStep[][] = [];
    // one part made bigger or given more copies: the one the question names, else the database
    const about = partsAsked(ws, q), part = about.find((id) => id === rel?.id) ?? about[0] ?? rel?.id ?? null;
    const oneWay = async (way: "bigger" | "more"): Promise<string | null> => {
      if (!kept || !part) return null;
      const from = ws.runs.get(kept)!, steps = await finishPausing(cheapestOneWayWork(from.arch, part, way, ws.base.nodes.find((n) => n.id === part)!.tier), breathe);
      const r = steps && runSteps(from.arch, steps, "none");
      if (!r || r.error) return null;
      const a = ws.alias();
      await ws.run(a, `${way === "bigger" ? "A larger instance" : "More replicas"}${otherSize(r.arch, part, ws.base.nodes.find((n) => n.id === part)!.tier.instanceSize, way)} for ${nameOf(ws, part)}${surge.length ? `, ${atSurge}` : ", the rest at its cheapest sizes"}`, r.arch, [...from.mutations, ...r.mutations]);
      return a;
    };
    for (const w of several.slice(0, 4)) {
      if (w.kind === "bigger" || w.kind === "more") {
        const a = await oneWay(w.kind);
        if (a) options.push(a); else left.push(part ? `${w.name} for {{node:${part}}}, because it does not pass every check at any size` : `${w.name}, because the question names no component it could apply to`);
        continue;
      }
      const m = w.kind === "swap" ? w.m : w.kind === "cache" ? pickNode(ws, q, ws.changes().filter((x) => x.kind === "insert_cache")) : null;
      const o = w.kind === "queue" ? await queueWrites() : m ? change(describeMutation(m, ws.base), m) : null;
      if (o) built.push(o.steps.filter((s) => s.kind === "mutation"));
      const alias = w.kind === "replica" ? (kept ? await addReplicas(ws, kept, rel!.id, surge.length ? `, ${atSurge}` : "") : null) : o ? await add(o.label, o.steps) : null;
      if (alias) options.push(alias); else left.push(`${w.name}, because this design has no place for it`);
    }
    if (several.length > 4) left.push(`${several.slice(4).map((w) => w.name).join(", ")}, because at most four options are compared at a time`);
    // "a cache and a queue": the two together are an option as well
    if (built.length === 2 && several.length === 2 && /\b(?:and|both|together|with)\b/.test(q)) { const both = await add("Both changes together", [...surge, ...built.flat()]); if (both) options.push(both); }
    const done = await finishTemplate(ws, [...new Set(options)].filter(Boolean) as string[]);
    return left.length ? { ...done, markdown: `Not compared: ${left.join("; ")}.\n\n${done.markdown}` } : done;
  }
  if (!surge.length && !answered && HEADROOM_QUESTION.test(q)) return headroomAnswer(ws, add);
  if (FIRST_QUESTION.test(q)) { const first = await breaksFirst(ws, surge, add); if (first) return first; }
  if (!surge.length && !answered && PASS_QUESTION.test(q)) {
    if (ws.runs.get("base")!.result.verdict === "FEASIBLE") return { markdown: `It passes every check already, so nothing has to change. ${statusLine(ws)} Ask how much more traffic it can take, or how to make it cheaper.`, options: null, recommended: null };
    return cheaper(ws, surge, add);
  }
  if (!surge.length) {
    if (UNIT_PRICE_QUESTION.test(q)) return { markdown: `That is not answered: the engine prices the whole design for a month, and calculates no price for one request or one customer. The report's cost list shows what each component is billed for. ${statusLine(ws)}`, options: null, recommended: null };
    if (FAIR_QUESTION.test(q) && /\b(?:price|pric(?:ed|ey)|costs?|bill|pay\w*|spend\w*|expensive|deal|value|month)\b|[$€£]/.test(q)) {
      const done = await cheaper(ws, surge, add);
      return { ...done, markdown: `The engine has no prices of other companies' designs to compare with. What it can say is whether this load can be carried for less.\n\n${done.markdown}` };
    }
    const direct = /\b(?:remove|get rid of|take out|delete|drop)\b/.test(q) || (NEED_QUESTION.test(q) && !pair && partsAsked(ws, q).length > 0) ? await removePart(ws, q, add) : LOSS_QUESTION.test(q) && !(ws.base.constraints.requireN1 && /cheap/.test(q)) ? await lossAnswer(ws, q) : SLOW_QUESTION.test(q) ? slowAnswer(ws) : null;
    if (direct) return direct;
  }
  const hasQueue = ws.base.nodes.find((n) => getType(n.type)?.trait === "buffer"), asksQueue = /queue|async/.test(q) || SWAP_WORDS.some((w) => w.re.test(q) && getType(w.type)?.trait === "buffer");
  const swap = pair && of(pair.from) ? pickNode(ws, q, ws.changes().filter((m) => m.kind === "swap_type" && m.toType === pair.to && getType(ws.base.nodes.find((n) => n.id === m.node)!.type)?.id === pair.from)) : askedSwap(ws, q);
  if (!swap && pair && of(pair.from) && !buffers.length) {
    const from = getType(pair.from)!.label, to = getType(pair.to)!.label, an = (x: string) => (/^[aeiou]/i.test(x) ? `an ${x}` : `a ${x}`);
    return { markdown: `Not compared: {{node:${of(pair.from)!.id}}} is ${an(from)}, and ${an(to)} does a different job, so it cannot stand in its place. ${statusLine(ws)}`, options: null, recommended: null };
  }
  if (swap?.kind === "swap_type" && /\bmongo|\bcassandra/.test(q) && getType(swap.toType)?.id === SWAP_WORDS[0].type) note = "The NoSQL store priced here is Amazon DynamoDB, not the product the question names, whose price and limits differ.";
  if (swap) other = { label: describeMutation(swap, ws.base), steps: [...surge, { kind: "mutation", id: mutationId(swap) }] };
  else if (/\bcach(?:e|es|ing)\b/.test(q)) {
    const m = pickNode(ws, q, ws.changes().filter((x) => x.kind === "insert_cache"));
    if (m) other = { label: describeMutation(m, ws.base), steps: [...surge, { kind: "mutation", id: mutationId(m) }] };
    else note = "No further cache can be added to this design: every store that could use one already has it, or takes no reads.";
  }
  else if (asksQueue && (!hasQueue || (/\b(?:should|would|could|add|put|send|move)\b/.test(q) && await queueWrites()))) {
    other = await queueWrites();
    if (other) note = "A queue lets the caller go on before the work is stored, so it suits work that may wait: a read straight afterwards may not see it yet.";
    if (other && hasQueue) note = `The design already has a queue, {{node:${hasQueue.id}}}; this is one more, for writes that do not go through it. ${note}`;
  }
  else if (rel && /replica/.test(q) && !LOSS_QUESTION.test(q)) replica = true;
  else if (/cheap|sav(?:e|ing)|reduce (?:the )?(?:cost|bill|spend)|cut (?:the )?(?:cost|bill|spend)|(?:lower|less) (?:the )?(?:cost|bill|money|spend)|cost less/.test(q)) return cheaper(ws, surge, add);
  else if (/bigger|larger|scale|more (?:machines|copies|instances|servers)|vertical|horizontal|machine/.test(q)) {
    const scaled = await scaleUpOrOut(ws, surge, partsAsked(ws, q));
    if (scaled) return scaled;
  }
  else if (asksQueue && hasQueue) note = `The design already has a queue: {{node:${hasQueue.id}}}.`;
  if (!surge.length && !other && COST_QUESTION.test(q)) return costAnswer(ws, q, add);
  if (!other && !replica && !surge.length && ws.keepConsistent && !note && ws.weakens("base")) return await finishTemplate(ws, ["base"]);
  if (!other && !replica && !surge.length && ws.keepConsistent && !note && !STATUS_QUESTION.test(q)) {
    const kept = ws.runs.get("base")!.result.verdict === "FEASIBLE" ? null : await sameParts(), byName = ws.otherCaches(ws.base).length > 0;
    // a cache that holds other data by its name: the design without it stands beside, for when the name is wrong
    const strict = byName ? await add("Without a cache", [...consistentSteps(ws.base)]) : null;
    const done = await finishTemplate(ws, ["base", kept, strict].filter(Boolean) as string[]);
    const late = ws.base.nodes.filter((n) => getType(n.type)?.trait === "buffer").map((n) => `{{node:${n.id}}}`);
    return { ...done, markdown: `${byName ? "The stores in this design are strongly consistent, and no cache stands in front of the data the question is about, as far as the names tell" : "No store or cache in this design answers with old data: the stores are strongly consistent, and no cache stands in front of them"}, so for reads it can stay as it is.${late.length ? ` What goes through ${late.join(" and ")} is stored a moment after the caller is answered, so a read right afterwards may not see it.` : ""}${kept ? " It does not pass its other checks as it stands, so the sizes that do are beside it." : ""}\n\n${done.markdown}` };
  }
  if (!other && !replica && !surge.length && ws.limitsAsked && !note) {
    const kept = await sameParts();
    // the sizes alone do not reach the limit, or the question is what to change: changes of parts are tried too
    if (!kept || ws.runs.get(kept)!.result.verdict !== "FEASIBLE" || /\bchang|\bhow\b/.test(q)) return cheaper(ws, surge, add);
    return await finishTemplate(ws, ["base", kept]);
  }
  if (!other && !replica && !surge.length) {
    const fc = ws.figureHandle("base", "total.cost");
    const first = ws.runs.get("base")!.result.checks.find((c) => !c.passed);
    const lim = first?.limiting?.figure ? ws.figureHandle("base", first.limiting.figure) : null;
    const busy = [...ws.runs.get("base")!.result.nodes].filter((n) => n.utilisation?.value != null).sort((x, y) => y.utilisation!.value! - x.utilisation!.value! || (x.nodeId < y.nodeId ? -1 : 1))[0];
    const hb = busy ? ws.figureHandle("base", `node.${busy.nodeId}.utilisation`) : null;
    // without the model only some questions can be answered: say so rather than let a status line pass for an answer
    const has = SWAP_WORDS.find((w) => w.re.test(q)), have = has && ws.base.nodes.find((n) => n.type === has.type);
    if (!note && have) note = `The design already uses this: {{node:${have.id}}} is ${/^[aeiou]/i.test(getType(have.type)!.label) ? "an" : "a"} ${getType(have.type)!.label}.`;
    if (!note && !answered && !STATUS_QUESTION.test(q)) note = "That question was not answered: it needs the AI model, which is not available, so this is only the design's current status. Without the model you can ask about a traffic surge, bigger or more machines, read replicas, a cache, a queue, swapping a component (NoSQL, serverless, an API gateway), or how much more traffic it can take, or making the design cheaper.";
    return { markdown: `${note ? `${note}\n\n` : ""}The current design is {{verdict:base}}. It costs {{${fc}}} in total, and ${pathPhrase(ws, "base")}.${hb ? ` Its busiest component is {{node:${busy.nodeId}}}, at {{${hb}}} of its capacity${busy.health === "saturated_draining" ? ": a queue holds what it cannot take at the peak, and it catches up afterwards" : ""}.` : ""}${lim ? ` The first check it fails is ${first!.id}, at {{${lim}}}.` : ""}`, options: null, recommended: null };
  }
  // no surge: the design as it stands is always the first option, with its resized copy beside it when it fails
  const a = await sameParts();
  const keep = surge.length ? [a] : ["base", a];
  let b: string | null = null;
  if (other) b = await add(other.label, other.steps);
  else if (replica && a && rel) {
    b = await addReplicas(ws, a, rel.id, surge.length ? `, ${atSurge}` : ", the rest at its cheapest sizes");
  } else if (surge.length) {
    const u = await add(`The current design at ${trafficName(surge, "a")}, not resized`, surge, "none");
    // resizing does not get there, or only for a price to plan for that is over the budget: changes of parts are tried too
    if (!a || ws.runs.get(a)!.result.verdict !== "FEASIBLE" || planOverBudget(ws, a)) return cheaper(ws, surge, add);
    if (u && a) { const order = [u, a]; return await finishTemplate(ws, order); }
  }
  const done = await finishTemplate(ws, [...keep, b].filter(Boolean) as string[]);
  return note ? { ...done, markdown: `${note}\n\n${done.markdown}` } : done;
}

/** The traffic a question adds, in words: a surge that passes, or normal traffic that has grown. */
const trafficName = (surge: ScenarioStep[], a: "a" | "the" = "the"): string => (surge[0]?.kind === "surge" ? `${a === "a" && /^(?:8|11|18|8\d)(?:\.|$)/.test(String(surge[0].level)) ? "an" : a} ${surge[0].level}× surge` : "the grown traffic");

const nameOf = (ws: Workspace, id: string) => ws.base.nodes.find((n) => n.id === id)?.label || id;

/** Read replicas on the design of run `from`, at their cheapest. */
export async function addReplicas(ws: Workspace, from: string, id: string, suffix: string): Promise<string | null> {
  const ra = ws.runs.get(from)!, n = ra.arch.nodes.find((x) => x.id === id)!;
  const r = runSteps(ra.arch, (await finishPausing(cheapestReplicasWork(ra.arch, id), breathe)) ?? [{ kind: "mutation" as const, id: `set_replicas:${id}:${Math.min(16, n.tier.replicas + 1)}` }], "none");
  if (r.error) return null;
  const a = ws.alias();
  await ws.run(a, `Read replicas on ${nameOf(ws, id)}${suffix}`, r.arch, [...ra.mutations, ...r.mutations]);
  return a;
}

/** The design's verdict, total and worst path, in a sentence that names nothing the user typed. */
export const statusLine = (ws: Workspace): string => `The current design is {{verdict:base}}. It costs {{${ws.figureHandle("base", "total.cost")}}} in total, and ${pathPhrase(ws, "base")}.`;

export type Asked = { kind: "swap"; name: string; m: Mutation } | { kind: "cache" | "replica" | "queue" | "bigger" | "more"; name: string };

/** The options a question sets against each other ("a cache or a read replica", "NoSQL vs a queue"). */
export function askedOptions(ws: Workspace, q: string, hasSql: boolean): Asked[] {
  if (!/\b(?:or|vs\.?|versus|against|compared?|than|instead\s+of|better|and|both)\b/.test(q)) return [];
  const out: (Asked & { at: number })[] = [];
  const swaps = ws.changes().filter((m) => m.kind === "swap_type");
  for (const w of SWAP_WORDS) {
    const at = q.search(w.re);
    if (at < 0 || w.verb) continue;
    const m = pickNode(ws, q, swaps.filter((x) => x.kind === "swap_type" && x.toType === w.type));
    if (m) out.push({ kind: "swap", name: getType(w.type)!.label, m, at });
  }
  const has = (t: string) => ws.base.nodes.some((n) => getType(n.type)?.trait === t);
  const push = (re: RegExp, a: Asked) => { const at = q.search(re); if (at >= 0) out.push({ ...a, at }); };
  push(/\bcach(?:e|es|ing)\b/, { kind: "cache", name: "a cache" });
  if (hasSql) push(/\breplicas?\b/, { kind: "replica", name: "read replicas" });
  if (!has("buffer")) push(new RegExp(`\\bqueu(?:es?|ing)\\b|${SWAP_WORDS.filter((w) => getType(w.type)?.trait === "buffer").map((w) => w.re.source).join("|")}`), { kind: "queue", name: "a queue" });
  const structural = out.length;
  // sizes are options beside another part; "bigger or more machines?" alone is answered by sizing every full part both ways
  if (structural) {
    push(/\b(?:bigger|larger|beefier|upgrad\w+|upsiz\w+|vertical\w*|scal(?:e|ing)\s+(?:(?:it|the|our|a)\s+(?:[\w-]+\s+){0,3})?up)\b/, { kind: "bigger", name: "a larger instance" });
    push(/\b(?:more\s+(?:machines|copies|instances|servers|nodes)|horizontal\w*|scal(?:e|ing)\s+(?:(?:it|the|our|a)\s+(?:[\w-]+\s+){0,3})?out)\b/, { kind: "more", name: "more replicas" });
  }
  // "and" alone joins changes of parts; with sizes it is rarely a comparison
  return out.sort((a, b) => a.at - b.at);
}

export type TemplateAnswer = { markdown: string; options: string[] | null; recommended: string | null };

export type AddRun = (label: string, steps: ScenarioStep[], sizing?: ScenarioRequest["sizing"]) => Promise<string | null>;

/** "Does it survive losing a replica?", "Is a single load balancer a risk?": the engine's lose-one-copy result. */
export async function lossAnswer(ws: Workspace, q: string): Promise<TemplateAnswer> {
  const r = ws.runs.get("base")!.result, weak = r.reliability.spofNodeIds, asked = partsAsked(ws, q);
  const scope = "This covers losing one replica of one component. It does not cover losing a zone, a region, or data. The Optimize tab's review of a running system, and the limit \"survive losing a replica\" under Traffic, go further.";
  // a part named in the question, with copies left to carry on: the engine runs the design without one of them
  const part = asked.length === 1 ? ws.base.nodes.find((n) => n.id === asked[0]) : undefined;
  if (part && part.tier.replicas > 1 && !weak.includes(part.id)) {
    await breathe();
    const less = runSteps(ws.base, [{ kind: "mutation", id: `set_replicas:${part.id}:${part.tier.replicas - 1}` }], "none");
    if (!less.error) {
      const a = ws.alias();
      await ws.run(a, `The current design with one replica of ${nameOf(ws, part.id)} lost`, less.arch, less.mutations);
      const after = ws.runs.get(a)!.result, has = (run: string) => ws.runs.get(run)!.result.nodes.find((n) => n.nodeId === part.id)?.utilisation?.value != null;
      const load = has("base") && has(a) ? `: it goes from {{${ws.figureHandle("base", `node.${part.id}.utilisation`)}}} to {{${ws.figureHandle(a, `node.${part.id}.utilisation`)}}} of its capacity` : "";
      const others = weak.length ? `\n\nComponents with no second replica at all, which stop the requests that need them: ${weak.map((id) => `{{node:${id}}}`).join(", ")}.` : "";
      const lead = r.verdict !== "FEASIBLE" ? `The design does not pass its checks even with every replica running. With a replica of {{node:${part.id}}} lost, the rest take over its requests${load}.`
        : after.verdict === "FEASIBLE" ? `Yes. With a replica of {{node:${part.id}}} lost, the rest take over its requests and the design still passes every check${load}.`
        : `No. With a replica of {{node:${part.id}}} lost, the rest cannot carry its requests${load}. Another replica, or a larger size, gives it that room.`;
      return { markdown: `${lead}${others}\n\n${scope}`, options: null, recommended: null };
    }
  }
  const node = (id: string) => `{{node:${id}}}`;
  const said = r.reliability.resilient === null ? "The engine could not calculate what losing a replica does, because the design fails its checks as it stands."
    : r.reliability.resilient ? "Yes: when any component loses a replica, what is left still carries the load within the limits."
    : weak.length === 1 ? `No. ${node(weak[0])} has no second replica and nothing to take over, so losing it stops the requests that need it.`
    : weak.length ? `No. These components have no second replica and nothing to take over, so losing one stops the requests that need it: ${weak.map(node).join(", ")}.`
    : "No. Every component has something to take over, but after losing a replica what is left cannot carry the load within the limits.";
  // "what is the risk of losing the ledger?" is not asked for a yes or a no
  const lead = /^\s*(?:what|how|which|where|why|who)\b/.test(q) && !/^\s*what\s+(?:if|happens)\b/.test(q) ? said.replace(/^(?:No\.|Yes:)\s+(\{\{|\w)/, (_, c: string) => c.toUpperCase()) : said;
  const about = asked.length && !(weak.length === 1 && asked.length === 1 && asked[0] === weak[0]) ? ` ${asked.map((id) => (weak.includes(id) ? `${node(id)} is one of them: give it another replica or a standby.` : `${node(id)} is not one of the components that would stop it.`)).join(" ")}` : "";
  // what the missing copy costs, for the parts asked about or for all of them
  const want = (asked.some((id) => weak.includes(id)) ? asked.filter((id) => weak.includes(id)) : asked.length ? [] : weak).filter((id) => { const t = getType(ws.base.nodes.find((n) => n.id === id)!.type); return !!t && !t.fixedTier && t.maxReplicas > 1; });
  const two = want.length ? runSteps(ws.base, want.map((id) => ({ kind: "mutation" as const, id: `set_replicas:${id}:2` })), "none") : null;
  if (!two || two.error) return { markdown: `${lead}${about}\n\n${scope}`, options: null, recommended: null };
  const a = ws.alias();
  await ws.run(a, want.length > 1 ? "A second replica of each component that has none" : `A second replica of ${nameOf(ws, want[0])}`, two.arch, two.mutations);
  const more = compareTokens(ws, "base", a).rows.find((x) => x.figure === "total.cost"), after = ws.runs.get(a)!.result;
  const price = `**${proseLabel(ws, a)}**${want.length > 1 ? ` (${want.map(node).join(", ")})` : ""}, at the present size, brings the total to {{${ws.figureHandle(a, "total.cost")}}}${more ? `, a change of {{${more.handle}}} a month` : ""}. ${after.verdict === "FEASIBLE" ? "The design then passes every check" : "The design does not pass every check with it"}${after.reliability.resilient ? " and survives losing any one replica" : after.reliability.spofNodeIds.length ? `, and ${after.reliability.spofNodeIds.map(node).join(", ")} still ${after.reliability.spofNodeIds.length > 1 ? "have" : "has"} no spare` : ""}.`;
  return { markdown: `${lead}${about}\n\n${price}\n\n${scope}`, options: ["base", a], recommended: null };
}

/** The parts a question means, by name or by kind ("the load balancer"). */
/** words in a part's name that say nothing about which part it is, or that a question uses for something else */
const COMMON_WORDS = new Set("the and for with new main primary public private cost traffic peak queue cache machine machines server servers more bigger design".split(" "));
export function partsAsked(ws: Workspace, q: string): string[] {
  const named = namedNodes(ws.base.nodes, q).map((n) => n.id);
  if (named.length) return named;
  // "the API" for the only part whose name has that word ("Booking API")
  const words = new Set(q.match(/[a-z0-9]+/g) ?? []), byWord = new Map<string, string[]>();
  for (const n of ws.base.nodes) for (const w of new Set((n.label ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? [])) byWord.set(w, [...(byWord.get(w) ?? []), n.id]);
  const byName = [...byWord].filter(([w, ids]) => w.length > 2 && ids.length === 1 && words.has(w) && !COMMON_WORDS.has(w)).map(([, ids]) => ids[0]);
  if (byName.length) return [...new Set(byName)];
  const kinds = SWAP_WORDS.filter((w) => w.re.test(q)).map((w) => w.type);
  const roles = [/\b(?:database|db)\b/.test(q) && "datastore", /\bcache\b/.test(q) && "cache"];
  return ws.base.nodes.filter((n) => { const t = getType(n.type); return !!t && (kinds.includes(t.id) || roles.includes(t.role)); }).map((n) => n.id);
}

/** "What breaks first if traffic triples?": the design as it is at that load, its parts fullest first, then the resize. */
export async function breaksFirst(ws: Workspace, surge: ScenarioStep[], add: AddRun): Promise<TemplateAnswer | null> {
  const at = surge.length ? await add("The current design, not resized", surge, "none") : "base";
  if (!at) return null;
  const r = ws.runs.get(at)!.result;
  const parts = r.nodes.filter((n) => n.utilisationSync?.value != null).sort((x, y) => y.utilisationSync!.value! - x.utilisationSync!.value! || (x.nodeId < y.nodeId ? -1 : 1));
  if (!parts.length) return null;
  if (parts[0].utilisationSync!.value === 0) return { markdown: `No component takes any traffic yet, so nothing can break: connect the components from the entry point to the data store. ${statusLine(ws)}`, options: null, recommended: null };
  const over = parts.filter((n) => n.health === "critical");
  const full = (n: (typeof parts)[number]) => `{{node:${n.nodeId}}} at {{${ws.figureHandle(at, `node.${n.nodeId}.utilisation.sync`)}}} of its capacity`;
  const tied = (list: typeof parts) => list.filter((n) => n.utilisationSync!.value === list[0].utilisationSync!.value).length;
  const firstOnes = (list: typeof parts) => (tied(list) > 1 ? `${list.slice(0, tied(list)).map((n) => `{{node:${n.nodeId}}}`).join(" and ")} give way together, each at {{${ws.figureHandle(at, `node.${list[0].nodeId}.utilisation.sync`)}}} of its capacity` : `the first to give way is ${full(list[0])}`);
  const when = surge.length ? (surge[0].kind === "surge" ? `At {{${ws.figureHandle(at, "input.peak_multiplier")}}} normal traffic` : `At a normal {{${ws.figureHandle(at, "input.rps")}}}`) : "At today's traffic";
  const lead = over.length ? `${when}, ${firstOnes(over)}.${over.length > tied(over) ? ` Also at or over their limit: ${over.slice(tied(over), tied(over) + 4).map(full).join("; ")}.` : ""}`
    : `${when}, ${r.verdict === "FEASIBLE" ? "nothing breaks" : "no component runs out of capacity, though the design does not pass every check"}. The busiest component, and so the first to give way as traffic grows further, is ${full(parts[0])}.`;
  if (!over.length || !surge.length) return { markdown: lead, options: null, recommended: null };
  const fixed = await add("Keep the design", surge);
  if (!fixed) return { markdown: `${lead}\n\nResizing alone does not make this design cope at that load.`, options: null, recommended: null };
  const done = await finishTemplate(ws, [at, fixed]);
  return { ...done, markdown: `${lead}\n\n${done.markdown}` };
}

/** "How much more traffic can this take?": the last level it holds, what gives way next, and the response-time limit. */
export async function headroomAnswer(ws: Workspace, add: AddRun): Promise<TemplateAnswer> {
  const levels = [1, 2, 3, 5, 10, 20, 50, 100], fails = (ids: string[]) => (r: EngineResult) => r.checks.some((c) => ids.includes(c.id) && !c.passed && c.state !== "NOT_APPLICABLE");
  const load = highestPeak(ws.base, fails(["capacity", "drain", "limits"]), levels), late = highestPeak(ws.base, fails(["latency"]), levels);
  const now = ws.base.workload.peakMultiplier ?? 1, h = (f: string) => ws.figureHandle("base", f);
  const today = `Today's peak is {{${h("input.peak_multiplier")}}} the normal {{${h("input.rps")}}}`;
  const at = async (level: number, label: string) => { const a = level === now ? "base" : await add(label, [{ kind: "surge", level }], "none"); return a ? `{{${ws.figureHandle(a, "input.peak_multiplier")}}} normal traffic` : "that level"; };
  const gives = load.first?.result.checks.find((c) => !c.passed && c.limiting?.nodeId)?.limiting?.nodeId;
  // parts that reach their limit together are all named
  const used = (id: string) => load.first?.result.nodes.find((n) => n.nodeId === id)?.utilisationSync?.value ?? null;
  const all = gives ? [gives, ...load.first!.result.nodes.map((n) => n.nodeId).filter((id) => id !== gives && used(id) !== null && used(id) === used(gives))] : [];
  const cannot = `${all.map((id) => `{{node:${id}}}`).join(" and ")} ${all.length > 1 ? "are the first components" : "is the first component"} that cannot keep up.`;
  const next = gives ? ` Beyond that, ${cannot}` : "";
  const lines: string[] = [];
  if (load.holds === null) lines.push(`There is no room to grow: the design cannot carry even its normal traffic.${gives ? ` ${cannot}` : ""}`);
  else if (!load.first) lines.push(`${today}, and no component runs out of capacity at any peak that was tried, up to ${await at(load.holds, "The current design at the highest peak tried")}.`);
  else lines.push(`${today}. ${load.holds < now ? "The design does not carry that peak: it" : "The design"} holds up to ${await at(load.holds, "The current design at the most traffic it carries")}.${next}`);
  if (late.holds === null && late.first) lines.push("It misses its latency limit even at normal traffic.");
  else if (late.first && late.holds !== null && (load.holds === null || late.holds < load.holds)) lines.push(`Its latency limit gives way first: it is kept up to ${await at(late.holds, "The current design at the most traffic within the latency limit")}.`);
  lines.push("The stress test on the canvas shows each level in between. To plan for more, ask about a surge of a given size, and each way to get there is priced.");
  return { markdown: lines.join("\n\n"), options: null, recommended: null };
}

/** "Why is the worst path slow?": the route, and the parts that take most of its time. */
export function slowAnswer(ws: Workspace): TemplateAnswer | null {
  const r = ws.runs.get("base")!.result, path = r.latency.criticalPath;
  if (!path.length) return null;
  const ms = (id: string) => r.nodes.find((n) => n.nodeId === id)?.latency.value;
  const stuck = path.filter((id) => ms(id) == null);
  const lines = [...path].filter((id) => ms(id) != null).sort((a, b) => ms(b)! - ms(a)!).slice(0, 4).map((id) => {
    const u = ws.figureHandle("base", `node.${id}.utilisation`); // everything it serves, a queue's work included
    return `- {{node:${id}}}: {{${ws.figureHandle("base", `node.${id}.latency`)}}}${u && r.figures[`node.${id}.utilisation`]?.value != null ? `, with {{${u}}} of its capacity in use` : ""}`;
  });
  return { markdown: `The slowest route is ${path.map((id) => `{{node:${id}}}`).join(" → ")}, and ${pathPhrase(ws, "base")}.\n\n${stuck.length ? `Requests queue without end at ${stuck.map((id) => `{{node:${id}}}`).join(", ")}: more load arrives than it can serve.\n\n` : ""}${lines.length ? `The time goes here, longest first:\n${lines.join("\n")}\n\n` : ""}A component's delay grows steeply as it fills up, so more capacity helps most where a component is both slow and full.`, options: null, recommended: null };
}

/** "Why does the orders database cost so much?": what the part, or the design, is billed for, dearest first. */
export async function costAnswer(ws: Workspace, q: string, add: AddRun): Promise<TemplateAnswer> {
  const r = ws.runs.get("base")!.result, asked = partsAsked(ws, q);
  const cost = (id: string) => r.nodes.find((n) => n.nodeId === id)?.monthlyCost.value ?? 0;
  const ids = (asked.length ? asked : r.nodes.map((n) => n.nodeId)).sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1)).slice(0, 4);
  const h = (f: string) => ws.figureHandle("base", f);
  const lines = ids.map((id) => {
    const parts = Object.keys(r.figures).filter((f) => f.startsWith(`node.${id}.cost.`) && (r.figures[f].value ?? 0) > 0).sort((a, b) => r.figures[b].value! - r.figures[a].value!);
    const what = parts.map((f) => `${f.slice(`node.${id}.cost.`.length).replace(/^(\w+)\.band\d$/, "$1 beyond the volume step").replace(/[._]/g, " ")} {{${h(f)}}}`).join(", ");
    return `- {{node:${id}}}: {{${h(`node.${id}.cost`)}}}${parts.length > 1 ? `, made up of ${what}` : ""}. It has {{${h(`node.${id}.replicas`)}}} ${(r.figures[`node.${id}.replicas`]?.value ?? 0) === 1 ? "replica" : "replicas"}${h(`node.${id}.utilisation`) && r.figures[`node.${id}.utilisation`].value != null ? `, at {{${h(`node.${id}.utilisation`)}}} of its capacity${r.nodes.find((n) => n.nodeId === id)?.health === "saturated_draining" ? " at the peak: a queue holds the rest until it catches up" : ""}` : ""}.`;
  });
  const lead = `The whole design costs {{${h("total.cost")}}} a month. ${asked.length ? "Here is what the component you ask about is billed for" : "These components cost the most, dearest first"}:\n${lines.join("\n")}`;
  const same = await add("The same components", []);
  const lower = same && ws.runs.get(same)!.result.verdict === "FEASIBLE" && isCheaper(ws.runs.get(same)!.result.monthlyCost.value, r.monthlyCost.value);
  const full = r.nodes.filter((n) => n.health === "critical").map((n) => n.nodeId);
  if (!lower) return { markdown: `${lead}\n\n${full.length ? `The design does not pass as it stands: ${full.map((id) => `{{node:${id}}}`).join(" and ")} ${full.length > 1 ? "have" : "has"} more work than ${full.length > 1 ? "they" : "it"} can take, so the price is for too little capacity, not too much. Ask what breaks first, or how to make it cheaper, to see what passes.` : "Smaller sizes of the same components would not lower the bill and still pass. Ask how to lower the bill to see changes of components."}`, options: null, recommended: null };
  const done = await finishTemplate(ws, ["base", same]);
  return { ...done, markdown: `${lead}\n\n${done.markdown}` };
}

/** "Should we remove the cache?": the design without that part, against the design with it. */
export async function removePart(ws: Workspace, q: string, add: AddRun): Promise<TemplateAnswer | null> {
  const asked = partsAsked(ws, q);
  const m = [...ws.changes(), ...listCacheRemovals(ws.base)].find((x) => x.kind === "bypass_node" && asked.includes(x.node));
  if (!m) return asked.length ? { markdown: `{{node:${asked[0]}}} cannot simply be taken out: ${/data store|datastore/.test(getType(ws.base.nodes.find((n) => n.id === asked[0])?.type ?? "")?.role ?? "") ? "its data would have no home" : "the components on either side of it cannot stand in for it"}. Ask about swapping it for another kind of component instead.`, options: null, recommended: null } : null;
  return await finishTemplate(ws, ["base", await add("The same components", []), await add(describeMutation(m, ws.base), [{ kind: "mutation", id: mutationId(m) }])].filter(Boolean) as string[]);
}

/** The one a question names by id or label, otherwise the one on the costliest part. */
export function pickNode<M extends Mutation>(ws: Workspace, q: string, ms: M[]): M | null {
  const nodeOf = (m: Mutation) => (m.kind === "insert_cache" ? m.before : m.kind === "insert_queue" ? m.edge.split("~")[1] : "node" in m ? (m.node as string) : "");
  const res = ws.runs.get("base")!.result;
  const cost = (m: Mutation) => res.nodes.find((n) => n.nodeId === nodeOf(m))?.monthlyCost.value ?? 0;
  const names = new Set(namedNodes(ws.base.nodes, q).map((n) => n.id)), named = ms.filter((m) => names.has(nodeOf(m)));
  return [...(named.length ? named : ms)].sort((x, y) => cost(y) - cost(x) || (mutationId(x) < mutationId(y) ? -1 : 1))[0] ?? null;
}

export function askedSwap(ws: Workspace, q: string): Mutation | null {
  const swaps = ws.changes().filter((m) => m.kind === "swap_type");
  for (const w of SWAP_WORDS) {
    if (!w.re.test(q) || (w.verb && !SWAP_VERB.test(q))) continue;
    const m = pickNode(ws, q, swaps.filter((x) => x.kind === "swap_type" && x.toType === w.type));
    if (m) return m;
  }
  return null;
}

/** "How can this be cheaper?": the cheapest sizes of today's layout, and the cheapest single change of parts that
 *  passes (the changes the Workspace ranked, each sized by the Sizer). */
export async function cheaper(ws: Workspace, surge: ScenarioStep[], add: AddRun): Promise<TemplateAnswer> {
  const keepConsistent = ws.keepConsistent;
  const now = surge.length ? await add(`The current design at ${trafficName(surge, "a")}, not resized`, surge, "none") : "base";
  const sized = await add("The same components", surge, "optimise");
  const best = await cheapestChange(ws.base, [...ws.mutationHandles.values()].filter((m) => !(keepConsistent && givesUpConsistency(ws.base, m))), surge, breathe, ws.refused, keepConsistent);
  const feasibleCost = (a: string | null) => { const r = a ? ws.runs.get(a)!.result : null; return r?.verdict === "FEASIBLE" ? planningCost(r) ?? Infinity : Infinity; };
  const floor = Math.min(feasibleCost(now), feasibleCost(sized));
  const swapped = best && best.cost < floor ? await add(best.label, best.steps, "optimise") : null;
  const keptOut = keepConsistent ? "Changes that would give up strong consistency (another kind of store, a cache or a queue) are left out. " : "";
  const sizedHelps = sized && feasibleCost(sized) < feasibleCost(now);
  const options = [now, sizedHelps ? sized : null, swapped].filter(Boolean) as string[];
  // nothing fits the budget: what lowers the bill is still an answer, with the budget it misses said beside it
  if (floor === Infinity && !swapped && ws.base.constraints.budgetMonthlyUSD != null && now) {
    const free = { ...ws.base, constraints: { ...ws.base.constraints, budgetMonthlyUSD: null } }, today = ws.runs.get(now)!.result, works = today.checks.every((c) => c.passed || c.id === "budget"), spent = works ? today.monthlyCost.value ?? Infinity : Infinity;
    const onBudget = async (label: string, steps: ScenarioStep[]) => {
      const r = await finishPausing(runStepsWork(free, steps, "optimise"), breathe), cost = r.error ? null : runEngine(r.arch, { skipDigest: true });
      if (!cost || cost.verdict !== "FEASIBLE" || cost.monthlyCost.value === null || cost.monthlyCost.value >= spent) return null;
      const a = ws.alias();
      await ws.run(a, `${label}, at the cheapest sizes`, { ...r.arch, constraints: ws.base.constraints }, r.mutations);
      return a;
    };
    const change = await cheapestChange(free, [...ws.mutationHandles.values()].filter((m) => !(keepConsistent && givesUpConsistency(ws.base, m))), surge, breathe, ws.refused, keepConsistent);
    const lower = [await onBudget("The same components", surge), change ? await onBudget(change.label, change.steps) : null].filter(Boolean) as string[];
    if (lower.length) {
      const done = await finishTemplate(ws, [now, ...lower]);
      return { ...done, markdown: `${keptOut}No design that was tried fits the budget. ${works ? "Listed beside the design as it is are ones that lower the bill and miss the budget alone" : "Listed beside the design as it is, which misses other limits too, are the closest ones: they miss the budget alone"}.\n\n${done.markdown}` };
    }
  }
  const nonePasses = floor === Infinity && !swapped;
  const lead = keptOut + (nonePasses ? "No cheaper design that passes was found: neither other sizes nor any single change of components meets every limit." : floor === Infinity || feasibleCost(now) === Infinity ? `${ws.runs.get("base")?.result.verdict === "FEASIBLE" ? "With what your question asks, the current sizes are not enough" : "The design does not pass its checks as it stands"}, so what is listed is the cheapest way to pass, which may cost more than today: smaller or larger sizes, and the best single change of components where that costs less still.`
    : options.length > 1 ? "Every change of one component was sized to its cheapest passing sizes. Listed are the design as it is, and the smaller sizes and the best of those changes where they lower the bill."
    : "No cheaper design was found: neither smaller sizes nor any single change of components lowers the bill and still passes. The Architect (Optimize, then Find the lowest-cost design) also tries several changes together.");
  const done = await finishTemplate(ws, options);
  return { ...done, markdown: `${lead}\n\n${done.markdown}` };
}

/** "Bigger machine or more machines?": every overloaded part (under the surge, if asked) sized each way. */
export async function scaleUpOrOut(ws: Workspace, surge: ScenarioStep[], only: string[] = []): Promise<{ markdown: string; options: string[] | null; recommended: string | null } | null> {
  const start = surge.length ? runSteps(ws.base, surge, "none") : { arch: ws.base, mutations: [] as Mutation[], error: undefined };
  if (start.error) return null;
  // one part named, or nothing overloaded: that part (the busiest one, if none is named) both ways, the rest sized to pass
  const now = runEngine(start.arch, { skipReliability: true, skipDigest: true });
  const load = (id: string) => { const n = now.nodes.find((x) => x.nodeId === id); return n?.capacity?.value != null ? n.utilisationSync?.value ?? n.utilisation?.value ?? 0 : -1; };
  const sizes = (id: string) => { const t = getType(start.arch.nodes.find((n) => n.id === id)!.type); return !!t && !t.fixedTier && t.maxReplicas > 1 && load(id) >= 0; };
  const one = [...(only.length ? only : now.checks.some((c) => c.id === "capacity" && !c.passed) ? [] : start.arch.nodes.map((n) => n.id))].filter(sizes).sort((x, y) => load(y) - load(x) || (x < y ? -1 : 1))[0];
  if (one) { const both = await onePartBothWays(ws, surge, one); if (both) return both; }
  // only the parts the question names, unless those have room to spare
  let about = only.length ? only : undefined;
  let up = await finishPausing(sizeEveryOverloadedWork(start.arch, "vertical", about), breathe), out = await finishPausing(sizeEveryOverloadedWork(start.arch, "horizontal", about), breathe);
  if (about && !up.resized.length && !out.resized.length) { about = undefined; up = await finishPausing(sizeEveryOverloadedWork(start.arch, "vertical"), breathe); out = await finishPausing(sizeEveryOverloadedWork(start.arch, "horizontal"), breathe); }
  if (!up.resized.length && !out.resized.length) return null;
  const asIs = ws.alias();
  await ws.run(asIs, surge.length ? `The current design at ${trafficName(surge, "a")}` : "The current design", start.arch, start.mutations);
  const a = ws.alias();
  await ws.run(a, "Larger instances", up.arch, [...start.mutations, ...up.mutations]);
  const b = ws.alias();
  await ws.run(b, "More replicas", out.arch, [...start.mutations, ...out.mutations]);
  // the cheapest mix of the two, when it beats doing one of them throughout
  const z = await finishPausing(sizing(start.arch, { mode: "optimise", enforceBudget: true, enforceLatency: true }), breathe);
  let mix: string | null = null;
  if (z.architecture && z.result && cheaperThanAll(z.result, [a, b].map((x) => ws.runs.get(x)!.result))) {
    mix = ws.alias();
    await ws.run(mix, "The cheapest mix of both", z.architecture, [...start.mutations, ...z.mutations]);
  }
  const done = await finishTemplate(ws, [asIs, a, b, mix].filter(Boolean) as string[]);
  const parts = [...new Set([...up.resized, ...out.resized])].map((id) => `{{node:${id}}}`).join(", ");
  const why = `The components that are overloaded or make the path too slow (${parts}) are sized both ways${about ? ", and the other components are left as they are" : ""}. Larger instances keep fewer replicas to run and patch, but a machine that fails takes its tier down and the largest tier is a hard ceiling; more replicas also survive losing one and can be added at peaks, but they share whatever sits behind them, and a database's writes still go to its primary.`;
  const say = (n: SizingNote, way: string) => n.kind === "still_slow" ? `${way} alone cannot bring the worst path under the latency limit.`
    : n.kind === "cannot_cope" ? `{{node:${n.node}}} cannot be sized to cope.` : `{{node:${n.node}}} cannot take ${way === "More replicas" ? "more replicas" : "a larger instance"} far enough, so it gets its cheapest size instead.`;
  const notes = [...new Set([...up.notes.map((n) => `Larger instances: ${say(n, "Larger instances")}`), ...out.notes.map((n) => `More replicas: ${say(n, "More replicas")}`)])];
  return { ...done, markdown: `${why}\n\n${done.markdown}${notes.length ? `\n\n${notes.join(" ")}` : ""}` };
}

/** Said when more copies only pass on another size than the part has. */
const otherSize = (arch: Workspace["base"], id: string, was: string | null | undefined, way: "bigger" | "more") => (way === "more" && was && arch.nodes.find((n) => n.id === id)?.tier.instanceSize !== was ? ", of another size," : "");

/** One part on bigger machines, and on more of the machines it has, with every other part at its cheapest passing size. */
async function onePartBothWays(ws: Workspace, surge: ScenarioStep[], id: string): Promise<TemplateAnswer | null> {
  const kept = await finishPausing(runStepsWork(ws.base, surge, "optimise"), breathe);
  if (kept.error || runEngine(kept.arch, { skipDigest: true }).verdict !== "FEASIBLE") {
    // no sizes of these parts pass, so neither way can: say that, and what stands in the way
    const a = ws.alias();
    await ws.run(a, "The same components, at the cheapest sizes", kept.arch, kept.mutations);
    const done = await finishTemplate(ws, [...(surge.length ? [] : ["base"]), a]);
    return { ...done, markdown: `Neither gets this design to pass: with the components it has, no sizes meet every limit${surge.length ? ` at ${trafficName(surge)}` : ""}.\n\n${done.markdown}` };
  }
  const tier = ws.base.nodes.find((n) => n.id === id)!.tier, options: string[] = [], left: string[] = [], level = surge.length > 0;
  const forSurge = level ? `, sized for ${trafficName(surge)}` : "";
  for (const [way, name] of [["bigger", "Larger instances"], ["more", "More replicas"]] as const) {
    const steps = await finishPausing(cheapestOneWayWork(kept.arch, id, way, tier), breathe), r = steps && runSteps(kept.arch, steps, "none");
    if (!r || r.error) { left.push(way === "bigger" ? `A larger instance alone does not get {{node:${id}}} past every check${getType(ws.base.nodes.find((n) => n.id === id)!.type)?.replica ? ", with the replicas it has now" : ""}.` : `More replicas of {{node:${id}}} do not pass every check, at any size it comes in.`); continue; }
    const a = ws.alias();
    await ws.run(a, `${name}${otherSize(r.arch, id, tier.instanceSize, way)} for ${nameOf(ws, id)}${forSurge}`, r.arch, [...kept.mutations, ...r.mutations]);
    options.push(a);
  }
  if (!options.length) return null;
  const a = ws.alias();
  await ws.run(a, level ? `Keep the design${forSurge}` : "The same components, at the cheapest sizes", kept.arch, kept.mutations);
  const done = await finishTemplate(ws, [...(level ? [] : ["base"]), ...options, a]);
  const full = ws.runs.get("base")!.result.nodes.find((n) => n.nodeId === id)!, u = level ? null : ws.figureHandle("base", `node.${id}.${full.utilisationSync?.value != null ? "utilisation.sync" : "utilisation"}`) ?? ws.figureHandle("base", `node.${id}.utilisation`);
  const why = `{{node:${id}}} is sized both ways, and every other component is at its cheapest size that passes. Larger instances are fewer to run and patch, but a machine that is lost takes more of the capacity with it. More replicas lose less at once, but there are more of them to keep.`;
  const none = !level && ws.runs.get("base")!.result.verdict === "FEASIBLE" ? ` Neither is needed today${u ? `: it runs at {{${u}}} of its capacity` : ""}. The two are what a first step either way would cost.` : "";
  return { ...done, markdown: `${why}${none}${left.length ? ` ${left.join(" ")}` : ""}\n\n${done.markdown}` };
}

/** "What if we cut the API to four replicas?", "What if the hit ratio falls to 40%?": the design with that one setting
 *  changed and nothing else, beside the design as it is. Null when the question names no such setting. */
async function whatIfAnswer(ws: Workspace, q: string, surge: ScenarioStep[]): Promise<TemplateAnswer | null> {
  const start = surge.length ? runSteps(ws.base, surge, "none") : { arch: ws.base, mutations: [] as Mutation[], error: undefined };
  if (start.error) return null;
  const about = partsAsked(ws, q), copies = askedCopies(q), hit = askedHitRatio(q);
  let label = "", id = "", arch: Workspace["base"] | null = null, muts: Mutation[] = [];
  if (hit !== null) {
    const caches = start.arch.nodes.filter((n) => getType(n.type)?.trait === "read_absorber"), one = caches.find((n) => about.includes(n.id)) ?? caches[0];
    if (!one) return { markdown: `This design has no cache, so there is no hit ratio to change. Ask about adding a cache to see what one would do. ${statusLine(ws)}`, options: null, recommended: null };
    id = one.id;
    arch = { ...start.arch, nodes: start.arch.nodes.map((n) => (n.id === id ? { ...n, config: { ...n.config, cacheHitRatio: hit } } : n)) };
    label = `The current design with a hit ratio of ${Math.round(hit * 1000) / 10}% on ${nameOf(ws, id)}`;
  } else if (copies && about.length && !LOSS_QUESTION.test(q)) {
    const n = start.arch.nodes.find((x) => x.id === about[0])!, t = getType(n.type), k = copies.more ? n.tier.replicas + copies.n : copies.n;
    if (!t || k < 1 || k > t.maxReplicas || k === n.tier.replicas) return null;
    const r = runSteps(start.arch, [{ kind: "mutation", id: `set_replicas:${n.id}:${k}` }], "none");
    if (r.error) return null;
    id = n.id; arch = r.arch; muts = r.mutations;
    label = `The current design with ${k} ${k === 1 ? "replica" : "replicas"} of ${nameOf(ws, id)}`;
  }
  const kb = start.arch.workload.avgPayloadKB, times = !arch && /\bpayloads?\b|\b(?:request|response|message|answer)\s+sizes?\b/.test(q) ? multipleInWords(q) ?? (/\b(\d+(?:\.\d+)?)\s*(?:x|×|times)/.exec(q)?.[1] ? Number(/\b(\d+(?:\.\d+)?)\s*(?:x|×|times)/.exec(q)![1]) : null) : null;
  if (times && times > 0 && kb > 0) {
    arch = { ...start.arch, workload: { ...start.arch.workload, avgPayloadKB: Math.round(kb * times * 1000) / 1000 } };
    label = `The current design with ${arch.workload.avgPayloadKB} KB a request`;
  }
  const tier = arch ? undefined : ASKED_TIER.exec(q)?.[1];
  if (!arch && tier) {
    const fits = start.arch.nodes.filter((n) => getType(n.type)?.tiers.includes(tier)), n = fits.find((x) => about.includes(x.id)) ?? fits[0];
    if (!n) return { markdown: `No part of this design comes in the size ${tierName(tier)}. ${statusLine(ws)}`, options: null, recommended: null };
    if (resolveTier(n.tier.instanceSize) === tier) return { markdown: `{{node:${n.id}}} has that size already. ${statusLine(ws)}`, options: null, recommended: null };
    const r = runSteps(start.arch, [{ kind: "mutation", id: `set_tier:${n.id}:${tierName(tier)}` }], "none");
    if (r.error) return null;
    id = n.id; arch = r.arch; muts = r.mutations;
    label = `The current design with ${nameOf(ws, id)} at ${tierName(tier)}`;
  }
  if (!arch) return null;
  if (surge.length) { const u = ws.alias(); await ws.run(u, `The current design at ${trafficName(surge, "a")}, not resized`, start.arch, start.mutations); }
  const from = surge.length ? [...ws.runs.keys()].at(-1)! : "base", a = ws.alias();
  await ws.run(a, label, arch, [...start.mutations, ...muts]);
  // the part that fills up is what the change is felt in: the one changed, or the busiest behind a cache that answers less
  const res = ws.runs.get(a)!.result, busy = [...res.nodes].filter((n) => n.capacity?.value != null && n.utilisation?.value != null).sort((x, y) => y.utilisation!.value! - x.utilisation!.value! || (x.nodeId < y.nodeId ? -1 : 1))[0];
  const seen = [...new Set([hit === null ? id : null, busy?.nodeId])].filter((x): x is string => !!x && res.nodes.find((n) => n.nodeId === x)?.utilisation?.value != null);
  const steady = (x: string) => ws.runs.get(from)!.result.figures[`node.${x}.utilisation`]?.value === res.figures[`node.${x}.utilisation`]?.value;
  const loads = seen.filter((x) => !steady(x)).map((x) => { const was = ws.figureHandle(from, `node.${x}.utilisation`), is = ws.figureHandle(a, `node.${x}.utilisation`); return `{{node:${x}}} goes from {{${was}}} to {{${is}}} of its capacity`; });
  // it passed before and does not now: the sizes that make up for it, with their price
  let mend: string | null = null;
  if (hit !== null && res.verdict !== "FEASIBLE" && ws.runs.get(from)!.result.verdict === "FEASIBLE") {
    const z = await finishPausing(sizing(arch, { mode: "optimise", enforceBudget: true, enforceLatency: true }), breathe);
    if (z.architecture && z.result?.verdict === "FEASIBLE") { mend = ws.alias(); await ws.run(mend, "That setting, with the cheapest sizes that pass", z.architecture, [...start.mutations, ...muts, ...z.mutations]); }
  }
  const done = await finishTemplate(ws, [from, a, mend].filter(Boolean) as string[], mend ? [from] : times ? [a] : []);
  const lead = res.verdict === "FEASIBLE" ? "With only that setting changed, the design still passes every check." : "With only that setting changed, the design no longer passes every check.";
  const flat = times && !isCheaper(ws.runs.get(from)!.result.monthlyCost.value, res.monthlyCost.value) && !start.arch.workload.includeTransferOut ? " The bill stays the same, because data sent out is not counted in it: that can be switched on under Traffic." : "";
  return { ...done, markdown: `${copies?.more && hit === null ? `{{node:${id}}} has {{${ws.figureHandle(from, `node.${id}.replicas`)}}} ${start.arch.nodes.find((n) => n.id === id)!.tier.replicas === 1 ? "replica" : "replicas"} today. ` : ""}${ws.runs.get(from)!.result.verdict === "FEASIBLE" ? lead : "Only that setting is changed."}${flat}${loads.length ? ` ${loads.join(", and ")}.` : ""}\n\n${done.markdown}` };
}

/** Options that are the same design are one option: the first. The others are named with the one they equal, unless they
 *  are only the design as it is or at its cheapest sizes, which nobody asked about. */
export function distinct(ws: Workspace, options: string[]): { kept: string[]; same: [string, string][] } {
  const first = new Map<string, string>(), kept: string[] = [], same: [string, string][] = [];
  for (const o of options) {
    const run = ws.runs.get(o)!, h = run.result.runHash, twin = first.get(h);
    if (twin === undefined) { first.set(h, o); kept.push(o); }
    else if (twin !== o && !/^(?:Keep the design|The same parts|The current design)/.test(run.label)) same.push([o, twin]);
  }
  return { kept, same };
}

/** The run's total leaves out copies that it needs between peaks as well, so it is compared by the price with them kept. */
const slowKept = (ws: Workspace, alias: string): boolean => { const r = ws.runs.get(alias)!.result; return planningCost(r) !== r.monthlyCost.value; };

/** `leave`: runs that are listed for comparison and are no answer themselves, so never the one recommended. */
export async function finishTemplate(ws: Workspace, all: string[], leave: string[] = []): Promise<{ markdown: string; options: string[] | null; recommended: string | null }> {
  const { kept: asked, same } = distinct(ws, all);
  if (!asked.length) return { markdown: "No option could be built for this question. The current design is {{verdict:base}}.", options: null, recommended: null };
  let options = asked;
  let rec = cheapestFeasible(ws, options.filter((o) => !leave.includes(o)));
  // none of the asked-about options passes: look for the cheapest resize of the first one that does
  let fixNote: string | null = null;
  if (!rec && ws.keepConsistent && options.some((o) => ws.weakens(o))) {
    // every option may answer with old data: the same design without the parts that do
    const from = ws.runs.get(options[0])!, steps = consistentSteps(from.arch, ws.otherCaches(from.arch)), r = steps.length ? await finishPausing(runStepsWork(from.arch, steps, "optimise", undefined, true), breathe) : null;
    if (r && !r.error) {
      const a = ws.alias();
      await ws.run(a, `${describeSteps(from.arch, r.mutations.filter((m) => m.kind === "swap_type" || m.kind === "bypass_node")).join("; ")}, at the cheapest sizes`, r.arch, [...from.mutations, ...r.mutations]);
      const twin = options.find((o) => ws.runs.get(o)!.result.runHash === ws.runs.get(a)!.result.runHash);
      if (!twin && !ws.weakens(a)) { options = [...options, a]; rec = cheapestFeasible(ws, options); fixNote = "None of the designs above keeps strong consistency, so the same design without the components that may return old data is added."; }
    }
  }
  if (!rec && !options.some((o) => ws.runs.get(o)!.result.verdict === "FEASIBLE")) {
    const first = ws.runs.get(options[0])!;
    const z = await finishPausing(sizing(first.arch, { mode: "optimise", enforceBudget: true, enforceLatency: true }), breathe);
    if (z.architecture && z.result?.verdict === "FEASIBLE") {
      const a = ws.alias();
      await ws.run(a, "Cheapest resize that passes every check", z.architecture, [...first.mutations, ...z.mutations]);
      options = [...options, a];
      rec = a;
      fixNote = "None of the options asked about passes every check, so the cheapest resize of the first one that does is added.";
    } else fixNote = "Resizing alone does not make any option pass every check: run the Architect (Optimize, then Find the lowest-cost design), which also tries changing parts of the design.";
  }
  ws.listed = options;
  const lines: string[] = [];
  for (const o of options) {
    lines.push(`- **${proseLabel(ws, o)}**: {{verdict:${o}}}, {{${ws.figureHandle(o, "total.cost")}}} in total${slowKept(ws, o) ? `, or {{${ws.figureHandle(o, "total.cost.always")}}} with its peak capacity kept all month, because fewer replicas would be too slow` : ""}, ${pathPhrase(ws, o)}.`);
  }
  if (options.length === 2) {
    const { rows } = compareTokens(ws, options[0], options[1]);
    const cost = rows.find((r) => r.figure === "total.cost"), { figure, what } = limited(ws, options[1]), lat = rows.find((r) => r.figure === figure);
    if (cost) lines.push(`\nThe second option changes the total cost by {{${cost.handle}}}${lat ? ` and ${what ? `the ${what} of ` : ""}the worst path by {{${lat.handle}}}` : ""}.`);
  }
  if (ws.asksSpeed && options.length > 1) {
    const time = (o: string) => ws.runs.get(o)!.result.latency.mean.value ?? Infinity, quick = [...options].filter((o) => Number.isFinite(time(o))).sort((x, y) => time(x) - time(y));
    if (quick.length > 1 && time(quick[0]) < time(quick[1])) lines.unshift(`**${proseLabel(ws, quick[0])}** is the quicker one here: ${pathPhrase(ws, quick[0])}.\n`);
  }
  for (const [o, twin] of same) lines.push(`\n**${proseLabel(ws, o)}** comes out as the same design as **${proseLabel(ws, twin)}**, so it is listed once.`);
  const loose = ws.keepConsistent ? options.filter((o) => ws.weakens(o)) : [];
  if (loose.length) lines.push(`\n**Not recommended here:** ${loose.map((o) => `**${proseLabel(ws, o)}**`).join(" and ")} ${loose.length > 1 ? "do" : "does"} not keep strong consistency, which the question needs: a read may return old data, or a write may be answered before it is stored.`);
  const copied = ws.keepConsistent ? [...new Set(options.filter((o) => !loose.includes(o)).flatMap((o) => ws.runs.get(o)!.arch.nodes.filter((n) => getType(n.type)?.replica && n.tier.replicas > 1).map((n) => n.id)))] : [];
  if (copied.length) lines.push(`\n**To keep strong consistency:** ${copied.map((id) => `{{node:${id}}}`).join(" and ")} ${copied.length > 1 ? "have" : "has"} read replicas here, and a replica follows its primary a moment later. Reads that must be current have to go to the primary; the figures spread reads over every replica, so keep room on the primary for them.`);
  const aside = ws.keepConsistent ? [...new Set(options.flatMap((o) => ws.otherCaches(ws.runs.get(o)!.arch)))] : [];
  if (aside.length) lines.push(`\n**Check the cache:** ${aside.map((id) => `{{node:${id}}}`).join(" and ")} is taken, by its name, to hold other data than the question is about. If it also answers reads that must be current, take it out or send those reads past it.`);
  const cons = constraintsLine(ws, options);
  if (cons) lines.push(`\n${cons}`);
  const other = [...new Set(options.slice(1).flatMap((o) => tradeoffs(ws, options[0], o, [`**${proseLabel(ws, options[0])}**`, `**${proseLabel(ws, o)}**`])))];
  if (other.length) lines.push(`\n**Other trade-offs:**\n${other.map((t) => `- ${t}`).join("\n")}`);
  // the advice, which goes first: a reader who stops after it has the answer
  const advice: string[] = fixNote && rec ? [`${fixNote}\n`] : [];
  advice.push(rec ? `${cheapestWords(ws, options.filter((o) => !leave.includes(o) && !loose.includes(o)), rec)}${loose.length ? " and keeps strong consistency" : ""} is **${proseLabel(ws, rec)}**.` : loose.length ? "No option both passes every check and keeps strong consistency." : "No option passes every check; the report names each option's limiting figure.");
  if (!rec) {
    // still an answer: the one that misses the budget alone, for the least money, and what it changes
    const total = (o: string) => ws.runs.get(o)!.result.monthlyCost.value ?? Infinity;
    const only = options.filter((o) => !loose.includes(o) && ws.runs.get(o)!.result.checks.every((c) => c.passed || c.id === "budget") && ws.runs.get(o)!.result.checks.some((c) => c.id === "budget" && !c.passed)).sort((x, y) => total(x) - total(y));
    const next = only[1] ?? options.find((o) => o !== only[0] && ws.runs.get(o)!.result.checks.every((c) => c.passed || c.id !== "capacity"));
    if (only.length && options.length > 1) {
      const d = next ? compareTokens(ws, next, only[0]).rows.find((r) => r.figure === "total.cost") : undefined;
      advice.push(`**${proseLabel(ws, only[0])}** comes closest: the budget is the only limit it misses${d && next ? `, and it changes the total cost by {{${d.handle}}} against **${proseLabel(ws, next)}**` : ""}. Raise the budget, or lower the traffic it must carry.`);
    }
    if (fixNote) advice.push(fixNote);
  }
  if (rec) {
    // what the recommended resize changes, part by part, and what it costs when the extra capacity is not taken down
    const run = ws.runs.get(rec)!, sizes = run.mutations.filter((m) => m.kind === "set_tier" || m.kind === "set_replicas");
    const last = [...new Map(sizes.map((m) => [`${m.kind}:${"node" in m ? m.node : ""}`, m])).values()];
    if (last.length && last.length <= 8) advice.push(`Its sizes: ${last.map((m) => `{{${ws.changeHandle(m, run.arch)}}}`).join("; ")}.`);
    const slow = slowKept(ws, rec), budget = run.arch.constraints.budgetMonthlyUSD, always = run.result.costAlways.value;
    if (costsMoreKept(run.result))
      advice.push(slow ? `Plan for {{${ws.figureHandle(rec, "total.cost.always")}}} rather than that total: the total counts the extra replicas only while a peak lasts, and between peaks the fewer replicas it counts would miss the latency limit.${budget != null && always !== null && always > budget ? " The budget does not cover that, so either the budget or the limit has to give." : ""}` : `Its total counts the extra capacity only while a peak lasts; if that capacity is kept all month, the total is {{${ws.figureHandle(rec, "total.cost.always")}}}.`);
    // a cache is only as good as the share of reads it answers, and a change of parts for a few dollars is rarely worth it
    for (const m of run.mutations) if (m.kind === "insert_cache") {
      const c = run.arch.nodes.find((n) => !ws.base.nodes.some((b) => b.id === n.id) && run.arch.edges.some((e) => e.from === n.id && e.to === m.before));
      const hit = c && ws.figureHandle(rec, `node.${c.id}.hit_ratio`);
      if (hit) advice.push(`It assumes that {{node:${c.id}}} answers {{${hit}}} of the reads: measure that before counting on it.`);
    }
    const structural = (o: string) => ws.runs.get(o)!.mutations.some((m) => typeAdded(m) !== null || m.kind === "bypass_node");
    const plain = structural(rec) ? options.filter((o) => o !== rec && !structural(o) && ws.runs.get(o)!.result.verdict === "FEASIBLE" && !loose.includes(o)).sort((x, y) => planningCost(ws.runs.get(x)!.result)! - planningCost(ws.runs.get(y)!.result)!)[0] : undefined;
    if (plain && !slow && !slowKept(ws, plain) && smallSaving(run.result, ws.runs.get(plain)!.result)) {
      const d = compareTokens(ws, plain, rec).rows.find((r) => r.figure === "total.cost");
      if (d) advice.push(`The gain over **${proseLabel(ws, plain)}** is small ({{${d.handle}}} a month), so staying with the same components may be the better choice: it leaves nothing new to run.`);
    }
    // fewer copies can cost less because nothing is spare any more
    if (run.result.reliability.resilient === false && ws.runs.get("base")!.result.reliability.resilient === true) {
      const spof = run.result.reliability.spofNodeIds.filter((id) => ws.base.nodes.some((n) => n.id === id)).slice(0, 3);
      advice.push(`It gives up a safeguard the current design has: it no longer survives the loss of any one replica${spof.length ? ` (${spof.map((id) => `{{node:${id}}}`).join(", ")} ${spof.length > 1 ? "have" : "has"} no spare)` : ""}. Turn on the rule that the design must survive losing a replica to keep it.`);
    }
    const util = ws.runs.get(rec)!.result.figures["check.capacity.max_utilisation"];
    const top = busiestParts(run.result)[0];
    const h = util?.value !== null && util?.value !== undefined ? ws.figureHandle(rec, "check.capacity.max_utilisation") : null;
    if (h && util!.value! >= AT_RISK_UTILISATION) advice.push(`Its busiest component${top ? `, {{node:${top}}},` : ""} runs at {{${h}}}, in the range where real systems slow down sharply: plan for headroom.`);
  }
  return { markdown: `${advice.join("\n")}\n\n${lines.join("\n")}`, options, recommended: rec };
}
