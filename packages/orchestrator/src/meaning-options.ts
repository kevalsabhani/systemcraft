// More of the gate's meaning rules (meaning.ts): what a sentence claims about the options beside each other, without
// always citing a figure for it. Each claim is held against the engine's runs. Patterns for the usual wordings, no more.
import { isCheaper } from "@systemcraft/engine";
import { getType } from "@systemcraft/knowledge";
import type { TokenRef } from "@systemcraft/shared";
import type { MeaningContext, RunInfo } from "./meaning";

export interface OptionTools {
  ctx: MeaningContext;
  /** a kind of part and the words for it, as a pattern */
  kinds: [type: string, words: string][];
  ref: (inner: string) => TokenRef | undefined;
  add: (token: string, index: number) => void;
  /** the claim is turned round or left open by a word in it */
  hedged: RegExp;
  /** a token, as a pattern with its content as the one group */
  token: string;
  /** the parts by the names a text uses, in lower case */
  partNames: Map<string, string>;
}

/** two amounts, or two times, that a reader would call different */
const differ = (a: number, b: number) => isCheaper(a, b) || isCheaper(b, a);
const NAMED = String.raw`(?:\s+(?:option|design|version|store|database|layout|swap))?`;
const LIMIT = String.raw`(?:the\s+|its\s+|your\s+)?(?:stated\s+|monthly\s+)?(budget|latency\s+limit|response[\s-]time\s+limit)\b`;
const checkOf = (limit: string) => (/budget/i.test(limit) ? "budget" : "latency");

export function checkOptionClaims(prose: string, t: OptionTools): void {
  const { ctx, kinds, ref, add, hedged, token: T } = t, info: [string, RunInfo][] = [...(ctx.runInfo ?? [])], base = ctx.runInfo?.get("base");
  const all = (re: string) => prose.matchAll(new RegExp(re, "gi"));
  const claims = (re: string, bad: (m: RegExpMatchArray) => boolean) => { for (const m of all(re)) if (!hedged.test(m[0]) && bad(m)) add(m[0], m.index!); };
  const isTotal = (r?: TokenRef): r is TokenRef => r?.kind === "figure" && r.figure === "total.cost", isPath = (r?: TokenRef): r is TokenRef => r?.kind === "figure" && r.figure === "path.worst.latency";

  // ---- true of no design ----
  for (const re of [
    String.raw`\b(?:no|zero|without\s+(?:any|a))\s+(?:real\s+|serious\s+)?(?:downsides?|drawbacks?|trade-?offs?|disadvantages?)\b`,
    String.raw`\b(?:swap\w*|mov\w+|migrat\w+|switch\w*|add\w*|chang\w+)\b[^.!?\n{}]{0,50}\b(?:takes?|needs?|requires?|involves?|means?|is)\s+(?:no|zero)\s+(?:extra\s+|real\s+|additional\s+)?(?:work|effort|rework)\b`,
    String.raw`\b(?:unlimited|infinite|endless)\s+(?:capacity|scale|throughput)\b`,
    // a number without a numeral
    String.raw`\b(?:trinity|trio|quartet|quintet|hat[\s-]trick|octave)\b`, String.raw`\bas\s+many\s+[a-z]+\s+as\s+(?:there\s+are|fingers|days|a\s+(?:week|hand|month|year))\b`, String.raw`\bfingers?\s+(?:of|on)\s+(?:one|a|your|each)\s+hand\b`,
    String.raw`\ban\s+order\s+(?:larger|bigger|higher|smaller|lower|more|less)\b`, String.raw`\b(?:nearly|almost|virtually|practically)\s+(?:all|every|none)\s+(?:of\s+)?(?:the\s+)?(?:reads?|writes?|requests?|traffic|calls?)\b`, String.raw`\b(?:vast|overwhelming)\s+majority\b`,
  ]) for (const m of all(re)) add(m[0], m.index!);
  for (const [type, words] of kinds) {
    const consistency = getType(type)?.attributes.consistency, who = String.raw`(?<![\w-])(?:${words})\w*${NAMED}\**\s+`;
    if (consistency === "strong") claims(String.raw`${who}(?:gives?\s+up|loses?|lacks?|weakens?|sacrifices?|has\s+no)\s+(?:strong\s+)?consistency\b`, () => true);
    else if (consistency !== "not_applicable") for (const m of all(String.raw`(${who}(?:(?:also|always|will)\s+)?(?:guarantees?|ensures?|makes\s+sure|promises?))\s+(?:that\s+)?[^.!?\n{}]{0,50}\b(?:twice|double[\s-]\w+|consisten\w+|current|latest|up[\s-]to[\s-]date)\b`)) if (!hedged.test(m[1])) add(m[0], m.index!);
  }
  for (const m of all(String.raw`(?<![\w-])(?:cache|redis|read\s+(?:copy|copies|replicas?)|replicas?)\**\s+(?:will\s+)?(?:makes?|keeps?)\s+(?:every|all|each|the)\s+(?:reads?|answers?|data)\s+(?:always\s+)?(?:current|fresh|consistent|up[\s-]to[\s-]date)\b`)) add(m[0], m.index!);
  // a price is no slowdown, and a time no saving of money
  for (const m of all(String.raw`\b(?:slows?|speeds?|delays?|quickens?)\b[^.!?\n{}]{0,50}\bby\s+\**${T}`)) if (ref(m[1])?.unit === "usd_per_month") add(m[0], m.index!);
  if (!info.length) return;

  // ---- a figure of another design, given as today's ----
  const todays = (r: TokenRef | undefined) => { const was = isTotal(r) ? base?.cost : isPath(r) ? base?.time : undefined; return !!r && r.run !== "base" && was != null && typeof r.value === "number" && differ(r.value, was); };
  for (const m of all(String.raw`\b(?:today|currently|right\s+now|at\s+present|at\s+the\s+moment)\b(?!['’]s)[^.!?\n{},;:]{0,40}?${T}`)) if (todays(ref(m[1])) && !/\b(?:instead\s+of|against|than|from|to)\b/i.test(m[0])) add(m[0], m.index!);
  for (const m of all(String.raw`${T}\**\s+(?:a\s+month\s+|in\s+total\s+)?(?:today|currently|right\s+now|at\s+present)\b(?!['’]s)`)) if (todays(ref(m[1]))) add(m[0], m.index!);

  // ---- limits, of the run whose total it is or of every design with that kind of part ----
  for (const m of all(String.raw`${T}\**\s+(?:a\s+month\s+|in\s+total\s+)?(?:is|stays|falls|fits|keeps|remains|comes\s+in|lands|goes|runs)\s+(?:(?:well|just|comfortably|safely|far|slightly)\s+)?(within|under|inside|below|over|above|beyond)\s+${LIMIT}`)) {
    const r = ref(m[1]), run = r && (isTotal(r) || isPath(r)) ? ctx.runInfo!.get(r.run ?? "") : undefined, over = /over|above|beyond/i.test(m[2]);
    if (run && !hedged.test(m[0]) && run.failed.includes(checkOf(m[3])) !== over) add(m[0], m.index!);
  }
  const withKind = kinds.map(([type, words]) => ({ type, words, runs: info.filter(([, r]) => r.types?.includes(type)) })).filter((k) => k.runs.length > 0 && k.runs.length < info.length);
  const rest = (k: { runs: [string, RunInfo][] }) => info.filter(([a]) => !k.runs.some(([x]) => x === a));
  const able = (rs: [string, RunInfo][]) => rs.filter(([, r]) => !r.failed.includes("capacity") && r.cost !== null);
  for (const k of withKind) {
    const kind = String.raw`(?<![\w-])(?:${k.words})\w*${NAMED}\**`, link = String.raw`\s+(?:(?:also|still|would|will|then)\s+)*`;
    claims(String.raw`${kind}${link}(?:keeps?|stays?|is|fits?|remains?|comes?\s+in|lands?)\s+(?:(?:well|just|comfortably)\s+)?(?:to|within|under|inside|below)\s+${LIMIT}`, (m) => k.runs.every(([, r]) => r.failed.includes(checkOf(m[1]))));
    claims(String.raw`${kind}${link}(?:breaks?|exceeds?|misses?|blows?|goes\s+over)\s+${LIMIT}`, (m) => k.runs.every(([, r]) => !r.failed.includes(checkOf(m[1]))));
    // the verdict of a design without it
    for (const m of all(String.raw`${kind}\s*(?::|(?:is|comes\s+out(?:\s+as)?|would\s+be|stays|remains))\s+\**\{\{\s*verdict:([^{}\s]+)\s*\}\}`)) if (ctx.runInfo!.has(m[1]) && !k.runs.some(([a]) => a === m[1])) add(m[0], m.index!);
    // the cheapest, however it is put
    const mine = able(k.runs), others = able(rest(k)), pass = (rs: [string, RunInfo][]) => rs.filter(([a]) => ctx.runs.get(a) === "FEASIBLE"), low = (rs: [string, RunInfo][]) => Math.min(...rs.map(([, r]) => r.cost!));
    const [a, b] = pass([...mine, ...others]).length ? [low(pass(mine)), low(pass(others))] : [low(mine), low(others)];
    if (Number.isFinite(b) && isCheaper(b, a)) claims(String.raw`${kind}${link}(?:wins?\s+on\s+(?:price|cost)|(?:is|has)\s+the\s+(?:lowest|lower|smallest)\s+(?:cost|price|bill|total)|undercuts?)\b|\b(?:cheaper|cheapest|least\s+expensive)\b[^.!?\n{}]{0,40}\bis\s+\**(?:the\s+|to\s+[a-z]+\s+(?:to\s+)?(?:the\s+)?)?(?:${k.words})(?!\w*\**\s*(?:,?\s*(?:not|with|without)\b))`, () => true);
    if (mine.length && others.length) {
      const same = mine.some(([, x]) => others.some(([, y]) => !differ(x.cost!, y.cost!)));
      if (!same) claims(String.raw`${kind}[^.!?\n{}]{0,40}\b(?:bill|costs?|price|total)\s+(?:stays?|is|remains?)\s+(?:about\s+|roughly\s+)?(?:the\s+same|unchanged|flat)\b`, () => true);
    }
    const times = (rs: [string, RunInfo][]) => rs.map(([, r]) => r.time).filter((x): x is number => x != null), x = times(k.runs), y = times(rest(k)), TIME = String.raw`\b(?:response\s+times?|latency|the\s+(?:slowest|worst)\s+path)\s+`;
    if (x.length && y.length) {
      if (Math.max(...x) < Math.min(...y)) claims(String.raw`${TIME}(?:rises?|grows?|increases?|gets?\s+(?:worse|longer)|goes\s+up|suffers?)\s+(?:with|under|on)\s+(?:the\s+|a\s+)?(?:${k.words})`, () => true);
      if (Math.min(...x) > Math.max(...y)) claims(String.raw`${TIME}(?:falls?|drops?|improves?|gets?\s+(?:better|shorter)|goes\s+down)\s+(?:with|under|on)\s+(?:the\s+|a\s+)?(?:${k.words})`, () => true);
    }
  }
  // "the bill falls to {{the dearest total there is}}"
  const costs = info.map(([, r]) => r.cost).filter((c): c is number => c !== null);
  if (costs.length > 1) for (const m of all(String.raw`\b(?:bill|costs?|price|total)\s+(?:then\s+|would\s+|will\s+)?(falls?|drops?|goes\s+down|comes\s+down|shrinks?|rises?|goes\s+up|grows?|climbs?)\s+to\s+\**${T}`)) {
    const r = ref(m[2]), down = /fall|drop|down|shrink/i.test(m[1]);
    if (isTotal(r) && typeof r.value === "number" && !costs.some((c) => (down ? isCheaper(r.value as number, c) : isCheaper(c, r.value as number)))) add(m[0], m.index!);
  }

  // ---- which part is the busiest ----
  const tops = new Set(info.flatMap(([, r]) => r.busiest ?? [])), full = new Set(info.flatMap(([, r]) => r.full ?? []));
  if (tops.size) for (const s of prose.matchAll(/[^.!?\n]+/g)) {
    const m = /\s+(?:is|remains|stays)\s+(?:the\s+)?(?:(least\s+(?:busy|loaded|used))|(bottleneck|limiting\s+part|part\s+that\s+(?:fills\s+up|gives\s+way)\s+first))\b/i.exec(s[0]);
    if (!m || hedged.test(m[0]) || /\b(?:slow\w*|latency|response|time)\b/i.test(s[0])) continue;
    const before = s[0].slice(0, m.index).replace(/\*+$/, ""), id = /\{\{\s*node:([^{}\s]+)\s*\}\}$/.exec(before)?.[1] ?? [...t.partNames].find(([, l]) => before.toLowerCase().endsWith(l))?.[0];
    if (id && (m[1] ? tops.has(id) : !tops.has(id) && !full.has(id))) add(`${id}${m[0]}`, s.index! + m.index);
  }
}
