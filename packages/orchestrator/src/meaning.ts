// The gate's meaning rules. grounding.ts makes sure that every number is a token the engine computed; these rules check
// what the sentence says about the token: a latency is not called a cost, a monthly price is not given per day, a rise is
// not called a saving, a figure is not credited to another part or option, and a claim to pass is not made for designs
// that fail. They read patterns, not language: they catch the usual wordings and claim no more than that.
import { alike, isCheaper } from "@systemcraft/engine";
import { PART_WORDS, SPOKEN_NAMES, getType } from "@systemcraft/knowledge";
import type { GroundingCheck, TokenRef } from "@systemcraft/shared";
import { checkDesignClaims } from "./meaning-design";
import { checkOptionClaims } from "./meaning-options";

export interface RunInfo { label: string; cost: number | null; failed: string[];
  /** the run's peak multiplier, and its busiest part, or parts when they are equally busy */
  peak?: number; busiest?: string[];
  /** how long its worst path takes, in ms */
  time?: number | null;
  /** the parts over their capacity, and the type of each part */
  full?: string[]; kinds?: Map<string, string>;
  /** the component types in the run's design */
  types?: string[];
  /** it still passes after losing any one copy; left out when that was not worked out */
  resilient?: boolean }
export interface MeaningContext { handles: Record<string, TokenRef>; nodes?: Map<string, string>; runs: Map<string, string>; runInfo?: Map<string, RunInfo>; recommended?: string | null;
  /** parts that are strongly consistent in no design shown */
  weak?: Set<string>;
  /** the options a code-written answer lists: its "every option" and "no option" speak of these */
  listed?: string[] }

type Violation = GroundingCheck["violations"][number];

const T = String.raw`\{\{\s*([^{}]*?)\s*\}\}`;
/** words that can stand between a noun or verb and its figure without changing what the figure is about */
const FILL = String.raw`(?:\s+(?:is|are|was|of|at|to|by|in|on|a|an|the|its|total|totals|about|around|roughly|nearly|only|just|now|still|some|comes?|goes|stays?|falls?|drops?|rises?|would|will|be|then|month|monthly|cost|costs|bill|price|spend|latency|time|path|worst|slowest|worst-path|overall|up|down|under|over|above|below|another|extra)){0,6}\s*:?\s*\**`;
/** "the cache alone costs", "the database by itself takes" */
const ALONE = String.raw`(?:,?\s+(?:alone|itself|only|just|by\s+itself|on\s+its\s+own),?)?`;
/** the usual names for one part of a design */
const PART = String.raw`database|store|cache|queue|gateway|load\s+balancer|servers?|service|api`;
const COST = String.raw`\b(?:costs?|bill|price|spend(?:ing)?)`;
const LATENCY = String.raw`\b(?:latency|response\s+times?|(?:worst|slowest)[\s-]path(?:\s+takes)?|delay)`;
const LOAD = String.raw`\b(?:utili[sz]ation|runs?\s+at)`;
const FALL = String.raw`sav(?:es?|ed|ings?)|cheaper|less|lower(?:s|ed|ing)?|reduc(?:es?|ed|ing|tion)|cuts?|cutting|decreas(?:es?|ed|ing)|falls?|drops?|shrinks?|faster|trims?`;
const RISE = String.raw`adds?|adding|rais(?:es?|ed|ing)|increas(?:es?|ed|ing)|rises?|grows?|higher|dearer|costlier|slower|climbs?|more`;

const MONEY = new Set(["usd_per_month"]), TIME = new Set(["ms", "minutes"]);
const isAmount = (u?: string) => !!u && u !== "factor" && u !== "count";

/** "does not cut", "instead of saving": the words just before turn the claim round, so it is left alone */
const TURNED = /\b(?:not|never|no|without|instead\s+of|rather\s+than|neither|nor|cannot|n't)\b[^.;,]{0,24}$/i;
const HEDGED = /\b(?:no|none|not|nor|never|neither|nothing|without|cannot|would|could|might|if|unless|until|fails?|breaks?|misses?|n't)\b/i;

const CLAIMS: { re: RegExp; false: (r: RunInfo[], verdicts: string[]) => boolean }[] = [
  { re: /\b(?:safe\s+to\s+(?:ship|launch|deploy|run)|ready\s+(?:for\s+production|to\s+(?:ship|launch|go))|good\s+to\s+go|production[\s-]ready|nothing\s+(?:to\s+fix|needs\s+(?:fixing|changing)))\b/i, false: (_r, v) => !v.includes("FEASIBLE") },
  { re: /\b(?:(?:stays?|is|remains?|comes?\s+in|lands?|fits?)\s+(?:\w+\s+)?(?:within|under|inside|below)\s+(?:the\s+|its\s+|your\s+)?(?:stated\s+|monthly\s+)?budget|(?:meets?|fits?)\s+(?:the|its|your)\s+(?:stated\s+|monthly\s+)?budget)\b/i, false: (r) => r.length > 0 && r.every((x) => x.failed.includes("budget")) },
  { re: /\b(?:(?:stays?|is|remains?)\s+(?:\w+\s+)?(?:within|under|inside|below)\s+(?:the\s+|its\s+|your\s+)?latency\s+(?:limit|target)|meets?\s+(?:the|its|your)\s+latency\s+(?:limit|target))\b/i, false: (r) => r.length > 0 && r.every((x) => x.failed.includes("latency")) },
  { re: /\b(?:cop(?:es?|ed|ing)\s+with|handles?|carr(?:y|ies)|absorbs?|withstands?|survives?|keeps?\s+up\s+with)\s+(?:the\s+|this\s+|that\s+)?(?:whole\s+|full\s+|entire\s+)?(?:surge|load|peaks?|traffic|spikes?)\b/i, false: (r) => r.length > 0 && r.every((x) => x.failed.includes("capacity")) },
];

/** What a sentence may call a kind of part, for the figures credited to it. */
const KINDS: [string, string][] = PART_WORDS.map((n) => [n.type, `(?:${[n.re, ...SPOKEN_NAMES.filter((x) => x.type === n.type).map((x) => x.words.replace(/\\b/g, "") + "\\w*")].join("|")})`]);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function checkMeaning(prose: string, ctx: MeaningContext): Violation[] {
  const out: Violation[] = [];
  const add = (token: string, index: number) => { if (!out.some((v) => v.index === index)) out.push({ token: token.replace(/\s+/g, " ").trim().slice(0, 120), index, kind: "meaning", rule: "MEANING" }); };
  const ref = (inner: string): TokenRef | undefined => ctx.handles[inner.trim()];
  const each = (re: string, bad: (t: TokenRef, m: RegExpExecArray) => boolean, group = 1) => {
    for (const m of prose.matchAll(new RegExp(re, "gi"))) { const t = ref(m[group] ?? m.slice(1).find((x) => x !== undefined) ?? ""); if (t && t.kind !== "mutation" && bad(t, m as RegExpExecArray)) add(m[0], m.index!); }
  };

  // the noun and the unit
  each(`${COST}${FILL}${T}`, (t, m) => isAmount(t.unit) && !MONEY.has(t.unit!) && t.unit !== "percent" && !new RegExp(LATENCY, "i").test(m[0]));
  each(`${LATENCY}${FILL}${T}`, (t, m) => isAmount(t.unit) && !TIME.has(t.unit!) && !new RegExp(COST, "i").test(m[0]));
  each(`${LOAD}${FILL}${T}`, (t) => MONEY.has(t.unit ?? "") || t.unit === "ms");
  each(`${T}\\**\\s+(?:of|in)\\s+(?:latency|delay|response\\s+time)\\b`, (t) => isAmount(t.unit) && !TIME.has(t.unit!));
  each(`${T}\\**\\s+(?:(?:a|per|each|every)\\s+month|monthly|in\\s+(?:cost|spend))\\b`, (t) => t.unit === "ms");
  // "each request costs {{a month's cost}}", "{{a month's cost}} per annum"
  each(`\\b(?:each|every|one|a|per)\\s+(?:request|user|call|query|message|order|day|hour|week|year|minute)\\s+(?:costs?|is|comes\\s+to|adds?)${FILL}${T}`, (t) => MONEY.has(t.unit ?? ""));
  each(`${T}\\**\\s*(?:\\/\\s*)?(?:per\\s+annum|p\\.\\s?a\\.|annually|a\\s+head)`, (t) => MONEY.has(t.unit ?? ""));
  // a percentile is its own figure, not the mean; and there is no error rate, uptime or yearly price to cite at all
  const quantile = (word: string, t: TokenRef) => TIME.has(t.unit ?? "") && t.kind === "figure" && !/^input\./.test(t.figure ?? "") && !new RegExp(/9\s*9/.test(word) ? "p99" : /9\s*5/.test(word) ? "p95" : "$^").test(t.figure ?? "");
  each(`\\b(p\\s?(?:50|90|95|99)|(?:50|90|95|99)(?:th)?[\\s-]+percentile|median|tail)\\b[^.;,{}]{0,40}?${T}`, (t, m) => quantile(m[1], t), 2);
  each(`${T}\\**\\s+(?:at|for|as|is)\\s+(?:the\\s+|its\\s+)?(p\\s?(?:50|90|95|99)|(?:50|90|95|99)(?:th)?[\\s-]+percentile|median)\\b`, (t, m) => quantile(m[2], t));
  each(`\\b(?:error|failure|success)\\s+rates?\\b[^.;,{}]{0,30}?${T}|\\b(?:availability|uptime|durability)\\b[^.;,{}]{0,30}?${T}`, (t) => !/availab|reliab/.test(t.figure ?? ""));
  each(`\\bhit\\s+(?:ratio|rate)s?\\b[^.;,{}]{0,30}?${T}`, (t) => !/hit/.test(t.figure ?? ""));
  each(`\\b(?:yearly|annual|daily|weekly|hourly|quarterly)\\s+(?:bill|cost|price|spend(?:ing)?|total|saving|budget)s?\\b[^.;,{}]{0,30}?${T}`, (t) => MONEY.has(t.unit ?? ""));
  // "the saving from NoSQL is {{+…}}": a difference that is not a fall is no saving, whatever stands between
  each(`\\b(?:savings?|discount|shav(?:es?|ed|ing)|knock(?:s|ed|ing)?|slash(?:es|ed|ing)?)\\b[^.;,{}]{0,40}?${T}`, (t) => (t.kind === "comparison" && typeof t.value === "number" && t.value > 0) || (t.kind === "figure" && /^total\.cost/.test(t.figure ?? "")));
  // a saving or an increase is a difference between two runs: the cost of one run is not one
  each(`\\b(?:sav(?:es?|ed|ings?(?:\\s+of|\\s+is|\\s+are)?)|cheaper\\s+by|dearer\\s+by|(?:${FALL}|${RISE})\\s+(?:the\\s+)?(?:\\w+\\s+){0,2}by)\\s*:?\\s*\\**(?:about\\s+|around\\s+|up\\s+to\\s+|you\\s+)?${T}`, (t) => t.kind === "figure" && /^total\.cost|\.cost$|^path\.|\.latency$/.test(t.figure ?? ""));
  // the bill after a repair is the whole bill of the resized design: it is no extra, and each of its two figures has one name
  const repair = (t: TokenRef) => /^confidence\.repair_cost\./.test(t.figure ?? ""), wrongName = (word: string, t: TokenRef) => repair(t) && (/worst|most|more|max|low/i.test(word) || /median/i.test(word) !== /p50$/.test(t.figure!));
  each(`\\b(?:plus|adds?|adding|one[\\s-]off(?:\\s+[a-z]+){0,2}\\s+of|(?:rises?|grows?|goes\\s+up|increases?)\\s+by|(?:extra|additional|added|further|another)(?:\\s+(?:cost|charge|spend(?:ing)?|money|bill|fee))?(?:\\s+(?:of|is|would\\s+be))?|(?:increase|surcharge|rise)\\s+of)\\s+(?:(?:a|an|another|further|extra|additional|about|around|roughly|only|just)\\s+)*\\**${T}`, repair);
  each(`${T}\\**\\s+(?:a\\s+month\\s+)?(?:more|extra|higher|dearer|on\\s+top|in\\s+addition|additional)\\b`, repair);
  each(`${T}\\**\\s+(?:a\\s+month\\s+)?(?:at|in|for|as)\\s+(?:the\\s+|its\\s+|a\\s+)?(median|worst|most|maximum|high\\s+end|upper\\s+end|low\\s+end)\\b`, (t, m) => wrongName(m[2], t));
  each(`\\b(median|at\\s+(?:worst|most)|worst\\s+case|(?:no|never)\\s+more\\s+than|(?:never|not)\\s+costs?\\s+more\\s+than|high\\s+end|maximum)(?:\\s+(?:monthly|costs?|bill|of|is|it|would|be|about|a|the))*\\s*:?\\s+\\**${T}`, (t, m) => wrongName(m[1], t), 2);
  // "… {{the bill after a repair}} …, on top of today's bill", in that sentence or in one that points back to it
  for (const s of prose.matchAll(/[^.!?\n]+(?:[.!?]+[ ]+(?:That|This|It|They|Both|These|Those)\b[^.!?\n]*)?/g)) {
    const m = /\b(?:on\s+top\s+of|in\s+addition\s+to|over\s+and\s+above|besides)\s+(?:the\s+|your\s+|its\s+)?(?:(?:today['’]s|current|existing|present|monthly|normal)\s+)*(?:bill|costs?|total|price|spend(?:ing)?|what\s+(?:you|it|the\s+design)\s+(?:pays?|costs?|spends?)|\{\{)/i.exec(s[0]);
    if (m && !TURNED.test(s[0].slice(0, m.index)) && [...s[0].matchAll(new RegExp(T, "g"))].some((x) => { const t = ref(x[1]); return !!t && repair(t); })) add(m[0], s.index! + m.index);
  }
  // a price for a month is not a price for a day, a year or a request
  each(`${T}\\**\\s*(?:\\/|(?:per|a|an|each|every)\\s+)(?:day|year|hour|week|minute|request|user|quarter|person|customer|head)\\b|${T}\\**\\s+for\\s+(?:each|every|one|a)\\s+(?:\\w+\\s+)?(?:day|year|hour|week|minute|request|user|quarter|person|customer)\\b|${T}\\**\\s+(?:covers?|pays?\\s+for|buys?|is\\s+for|for)\\s+(?:the|a|an|one|every)\\s+(?:whole\\s+|full\\s+|entire\\s+)?(?:day|year|week|quarter)\\b|${T}\\**\\s+(?:daily|yearly|annually|hourly|weekly)\\b`, (t) => MONEY.has(t.unit ?? ""));
  for (const m of prose.matchAll(new RegExp(`${T}\\**\\s+(?:daily|yearly|annually|hourly|weekly)\\b`, "gi"))) if (MONEY.has(ref(m[1])?.unit ?? "")) add(m[0], m.index!);

  each(`\\bsav(?:es?|ed|ings?(?:\\s+of|\\s+is|\\s+are)?)\\s*:?\\s*\\**(?:about\\s+|around\\s+|you\\s+|up\\s+to\\s+)?${T}`, (t) => t.kind === "figure" && !/headroom/.test(t.figure ?? ""));
  // the budget is the limit that was set, and what is in use is not what is left
  each(`\\bbudget\\**(?:\\s+(?:is|was|of|at|stands\\s+at))\\s*:?\\s*\\**${T}`, (t) => MONEY.has(t.unit ?? "") && !/budget/.test(t.figure ?? ""));
  each(`${T}\\**\\s+(?:a\\s+month\\s+)?(?:monthly\\s+)?budget\\b`, (t) => MONEY.has(t.unit ?? "") && !/budget/.test(t.figure ?? ""));
  each(`${T}\\**\\s+(?:of\\s+(?:its\\s+)?(?:capacity\\s+)?)?(?:headroom|left|spare|free|unused|idle|remaining|to\\s+spare|room)\\b`, (t) => /utili[sz]ation|at_risk_util/.test(t.figure ?? ""));
  each(`\\b(?:headroom|room\\s+left|spare\\s+capacity)\\s+(?:is|of|at)\\s*:?\\s*\\**${T}`, (t) => /utili[sz]ation|at_risk_util/.test(t.figure ?? ""));

  // a total or a path time stated as a step, a rest or a thing it is not
  const whole = (t: TokenRef) => t.kind === "figure" && /^total\.cost(?:$|\.always|\.during_peak)|^path\./.test(t.figure ?? "");
  each(`\\b(?:adds?|adding|improv(?:es?|ed|ing)\\s+by|worsens?\\s+by)\\s+(?:(?:a|an|another|further|extra|additional|about|roughly|only|just|up\\s+to|some)\\s+)*${T}`, whole);
  each(`${T}\\**\\s+(?:a\\s+month\\s+)?(?:left|spare|remaining|unspent|unused|to\\s+spare)\\s+(?:in|of|from|within|under)\\s+(?:the|its|your|this|that)\\s+budget\\b`, (t) => !/headroom/.test(t.figure ?? "") && t.kind === "figure");
  each(`${COST}\\s+(?:is|are|was|comes\\s+to|of)\\s+\\**${T}\\**(?!\\s+(?:of|more|less|higher|lower|dearer|cheaper|over|under|above|below))`, (t) => t.unit === "percent");
  each(`\\b(?:traffic|demand|request\\s+rate|load)\\s+(?:is|of|at|reaches|hits|peaks\\s+at)\\s+\\**${T}\\**(?!\\s+(?:of|reads?|writes?|more|higher|above|over))`, (t, m) => MONEY.has(t.unit ?? "") || t.unit === "ms" || (t.unit === "percent"
    // "both run at a load of {{how full a part is}}"
    && !(/^load\s+of/i.test(m[0]) && /util/.test(t.figure ?? "") && /\b(?:at|with|under)\s+an?\s+$/i.test(prose.slice(0, m.index)))));
  each(`\\b(?:handles?|serves?|carr(?:y|ies)|process(?:es)?|absorbs?|takes?\\s+on)\\s+\\**${T}`, (t) => MONEY.has(t.unit ?? "") || t.unit === "ms");
  each(`${T}\\**\\s+(?:requests?|users?|reads?|writes?|messages?|orders?|calls?|replicas?|copies)\\b`, (t) => MONEY.has(t.unit ?? "") || t.unit === "ms");
  // the slowest route's mean is no best case; how full a part is says nothing of failed requests or of the money spent
  each(`\\b(?:best[\\s-]case|fastest|shortest|minimum)\\b[^.;,{}]{0,30}?${T}`, (t) => /^path\.worst/.test(t.figure ?? ""));
  each(`${T}\\**\\s+of\\s+(?:the\\s+|all\\s+|its\\s+|your\\s+)?(?:requests?|calls?|users?|traffic|budget|bill|cost|time|reads?|writes?)\\b`, (t) => /utili[sz]ation|at_risk_util/.test(t.figure ?? ""));
  each(`\\b(?:each|every|one|a|per)\\s+(?:customer|user|client|person|visitor|tenant|order)\\s+(?:pays?|spends?|is\\s+charged|is\\s+billed)${FILL}${T}`, (t) => MONEY.has(t.unit ?? ""));
  each(`\\b(?:compute|storage|networking|the\\s+(?:database|cache|queue|store|gateway|load\\s+balancer|servers?|service))\\s+(?:costs?|is\\s+billed|comes\\s+to)${FILL}${T}`, (t) => t.kind === "figure" && /^total\.cost/.test(t.figure ?? "") && (ctx.nodes?.size ?? 0) > 1);
  // money here is always for a month, so it is never for another period or for each of something
  each(`${T}\\**,?\\s*(?:\\/|per|for\\s+(?:each|every))\\s*(?!month|mo\\b)[a-z]+`, (t) => MONEY.has(t.unit ?? ""));
  each(`(?:^|[.;:!?\\n]\\s*)\\**(?:yearly|annually|daily|weekly|hourly|(?:per|each|every|over\\s+a|in\\s+a)\\s+(?:year|day|week|hour))\\b[^.;{}\\n]{0,40}${T}`, (t) => MONEY.has(t.unit ?? ""));
  // "cost per booking is {{a month's cost}}", "it would be {{the whole total}} less"
  each(`\\b(?:costs?|price)\\s+(?:per|(?:of|for)\\s+(?:each|one|every|a\\s+single))\\s+(?!month)[a-z]+${FILL}${T}`, (t) => MONEY.has(t.unit ?? ""));
  each(`${T}\\**\\s+(?:a\\s+month\\s+)?(?:less|more|cheaper|dearer|lower|higher|faster|slower)\\b`, whole);
  // how full a part is says nothing of memory, of the mix of traffic, or of how much more it could take
  const fullness = (t: TokenRef) => /utili[sz]ation|at_risk_util/.test(t.figure ?? "");
  each(`\\b(?:memory|ram|disk|bandwidth|network|(?:read|write)\\s+(?:rate|share|ratio))(?:\\s+use|\\s+usage)?\\s+(?:is|of|at|runs\\s+at|stands\\s+at)\\s+\\**${T}`, fullness);
  each(`${T}\\**\\s+(?:more|extra|additional)\\s+(?:traffic|load|requests?|users?|reads?|writes?)\\b`, fullness);
  each(`${T}\\**\\s+of\\s+(?:the\\s+|all\\s+|its\\s+|your\\s+)?(?:messages?|rows?|records?|data|orders?|bookings?|quer(?:y|ies)|events?)\\b`, fullness);
  each(`\\b(?:most|many|some|few)\\s+(?:of\\s+the\\s+)?(?:reads?|writes?|requests?|calls?|users?)\\b,?\\s*\\(?\\**${T}`, fullness);
  // the whole bill given to one part, or said to hold what the engine never prices; the slowest route's mean given to every request
  if ((ctx.nodes?.size ?? 0) > 1) each(`\\b(?:accounts?\\s+for|makes?\\s+up|is\\s+responsible\\s+for)\\s+\\**${T}`, (t) => t.kind === "figure" && /^total\.cost/.test(t.figure ?? ""));
  if ((ctx.nodes?.size ?? 0) > 1) each(`\\bspends?\\s+\\**${T}\\**\\s+(?:in|at|on|inside|waiting\\s+(?:for|on))\\s+(?:the\\s+|a\\s+)?[a-z]`, (t) => /^path\./.test(t.figure ?? ""));
  each(`${T}\\**\\s+(?:is|as)\\s+(?:the|an)\\s+average\\s+(?:across|over|of|for)\\s+(?:all|every)\\b`, (t) => /^path\.worst/.test(t.figure ?? ""));
  for (const m of prose.matchAll(new RegExp(`\\b(?:tax(?:es)?|vat|support|staff(?:ing)?|salar(?:y|ies)|licen[cs]es?|wages?)\\b[^.;{}\\n]{0,30}\\b(?:is|are)\\s+(?:already\\s+)?(?:included|covered|part\\s+of|counted)\\b|${T}\\**\\s+(?:already\\s+)?(?:includes?|covers?)\\s+[^.;{}\\n]{0,30}\\b(?:tax(?:es)?|vat|support|staff|salar(?:y|ies)|licen[cs]es?|wages?)\\b`, "gi"))) if (!/\bnot\b/i.test(m[0])) add(m[0], m.index!);
  // promises no simulation can make
  for (const m of prose.matchAll(/\b(?:will\s+|can\s+|would\s+)?never\s+(?:go(?:es)?\s+down|fails?|crash(?:es)?|breaks?|be\s+(?:down|unavailable)|lose\s+(?:any\s+)?data)\b|\b(?:removes?|takes?\s+away|eliminates?)\s+(?:all\s+(?:of\s+)?)?(?:the\s+)?(?:[\w'’]+\s+){0,2}load\s+(?:entirely|completely|altogether|off\s+entirely)\b/gi)) add(m[0], m.index!);
  // a kind of part no design shown has cannot be called the cheapest, nor be given a design's total
  if (ctx.runInfo?.size) for (const [type, words] of KINDS) if ([...ctx.runInfo.values()].every((r) => r.types && !r.types.includes(type))) {
    for (const m of prose.matchAll(new RegExp(`(?<![\\w-])(?:${words})\\w*\\s+(?:is|would\\s+be|works\\s+out|comes\\s+out)\\s+(?:by\\s+far\\s+)?(?:the\\s+)?(?:cheapest|least\\s+expensive|cheaper|dearer|fastest|faster|slower)\\b`, "gi"))) if (!HEDGED.test(m[0])) add(m[0], m.index!);
    each(`(?<![\\w-])(?:${words})\\w*[^.;,{}\\n]{0,20}\\b(?:brings?|cuts?|takes?|drops?|lowers?|reduces?|raises?)\\b[^.;,{}\\n]{0,30}\\bto\\s+\\**${T}`, whole);
  }
  // the time of the whole route given as the time of one kind of part
  if ((ctx.nodes?.size ?? 0) > 1) each(`\\b(?:${PART})${ALONE}\\s+(?:answers?|responds?|replies|returns?|finish(?:es)?|takes)\\s+(?:in\\s+|within\\s+|about\\s+)?\\**${T}`, (t) => /^path\./.test(t.figure ?? ""));
  // what the bill mostly goes on is a share, and needs the figure of a part beside it
  for (const s of prose.matchAll(/[^.!?\n]+/g)) {
    const m = /\b(?:majority|bulk|lion['’]s\s+share|most)\s+of\s+(?:the|its|your)\s+(?:monthly\s+)?(?:cost|bill|spend(?:ing)?|money|total)\b|\b(?:bill|costs?|total|spend(?:ing)?|money|price)\b[^.;]{0,40}\b(?:is|are|goes|comes|pays)\s+(?:mostly|mainly|largely|chiefly|almost\s+(?:all|entirely)|nearly\s+all)\b/i.exec(s[0]);
    if (m && ![...s[0].matchAll(new RegExp(T, "g"))].some((x) => /^node\..*\.cost/.test(ref(x[1])?.figure ?? ""))) add(m[0], s.index! + m.index);
    const idle = /\b(?:almost|nearly|virtually|practically|all\s+but)\s+(?:idle|empty|unused|asleep)\b/i.exec(s[0]);
    if (idle && ![...s[0].matchAll(new RegExp(T, "g"))].some((x) => /utili[sz]ation/.test(ref(x[1])?.figure ?? ""))) add(idle[0], s.index! + idle.index);
    // "answered from memory", when no design shown has a cache
    const mem = /\b(?:answered|served|read|comes?|coming|kept)\s+(?:straight\s+|directly\s+)?(?:from|in)\s+(?:the\s+|a\s+|its\s+)?(?:cache|memory)\b/i.exec(s[0]);
    const designs = [...(ctx.runInfo?.values() ?? [])];
    if (mem && !HEDGED.test(s[0]) && designs.length && designs.every((r) => r.types && !r.types.some((t) => getType(t)?.trait === "read_absorber"))) add(mem[0], s.index! + mem.index);
  }
  // "drops from {{x}} to {{y}}", and a difference called better
  for (const m of prose.matchAll(new RegExp(`\\b(falls?|drops?|shrinks?|goes\\s+down|improves?|rises?|climbs?|grows?|jumps?|goes\\s+up|increases?|decreases?|cuts?|raises?|lowers?)\\b[^.;{}\\n]{0,40}\\bfrom\\s+\\**${T}\\**[^.;{}\\n]{0,20}\\bto\\s+\\**${T}`, "gi"))) {
    const x = ref(m[2]), y = ref(m[3]);
    if (typeof x?.value !== "number" || typeof y?.value !== "number" || x.unit !== y.unit || !(MONEY.has(x.unit ?? "") || TIME.has(x.unit ?? "")) || TURNED.test(prose.slice(0, m.index))) continue;
    if (/^(?:rise|climb|grow|jump|goes\s+up|increase|raise)/i.test(m[1]) ? y.value < x.value : y.value > x.value) add(m[0], m.index!);
  }
  for (const m of prose.matchAll(new RegExp(`${T}\\**\\s+(?:a\\s+month\\s+)?(better|worse)\\b`, "gi"))) { const t = ref(m[1]); if (t?.kind === "comparison" && typeof t.value === "number" && t.value !== 0 && (/better/i.test(m[2]) ? t.value > 0 : t.value < 0)) add(m[0], m.index!); }

  // "cheaper, at {{x}} against {{y}}": the two figures must stand the way the sentence says
  for (const m of prose.matchAll(new RegExp(String.raw`\b(cheaper|less\s+expensive|costs?\s+less|faster|lower|dearer|more\s+expensive|costs?\s+more|slower|higher)\b[^.!?\n{}]{0,60}${T}\**[^.!?\n{}]{0,40}?\b(?:against|versus|vs\.?|instead\s+of|rather\s+than|not|compared\s+(?:with|to)|down\s+from|up\s+from|than)\s+\**(?:the\s+)?[^.!?\n{}]{0,40}${T}`, "gi"))) {
    const x = ref(m[2]), y = ref(m[3]);
    if (x?.kind !== "figure" || y?.kind !== "figure" || x.unit !== y.unit || typeof x.value !== "number" || typeof y.value !== "number" || TURNED.test(prose.slice(0, m.index))) continue;
    if (/cheaper|less|faster|lower/i.test(m[1]) ? x.value > y.value : x.value < y.value) add(m[0], m.index!);
  }

  // the direction: only comparison tokens carry a sign
  const wrongWay = (word: string, t: TokenRef) => typeof t.value === "number" && t.value !== 0 && (new RegExp(`^(?:${FALL})$`, "i").test(word) ? t.value > 0 : t.value < 0);
  for (const m of prose.matchAll(new RegExp(`\\b(${FALL}|${RISE})\\b(${FILL})${T}`, "gi"))) {
    const t = ref(m[3]);
    if (t?.kind !== "comparison" || TURNED.test(prose.slice(0, m.index))) continue;
    // "adds a queue and falls by …": the direction word nearest the figure is the one that speaks of it
    const nearer = [...m[2].matchAll(/\b(falls?|drops?|rises?)\b/gi)].pop()?.[1];
    if (wrongWay(nearer ?? m[1], t)) add(m[0], m.index!);
  }
  for (const m of prose.matchAll(new RegExp(`${T}\\**\\s+(?:a\\s+month\\s+)?(${FALL}|${RISE})\\b`, "gi"))) {
    const t = ref(m[1]);
    if (t?.kind === "comparison" && wrongWay(m[2], t)) add(m[0], m.index!);
  }

  // whose figure it is: "{{node:db1}} costs {{a figure of api1}}", "<option b> costs {{a figure of run a}}"
  const HAS = String.raw`\**${ALONE}(?:\s*:|\s+(?:would\s+)?(?:needs?|requires?|amounts?\s+to|comes?\s+(?:to|in\s+at)|is(?=\s+\**\{\{[^{}]*\}\}\**\s+(?:busy|full|used|loaded|of\s+its))|costs?|takes?|runs?\s+at|is\s+at|works\s+at|has|carries|uses))${FILL}`;
  for (const m of prose.matchAll(new RegExp(String.raw`\{\{\s*node:([^{}\s]+)\s*\}\}${HAS}${T}`, "gi"))) {
    const of = /^node\.([^.]+)\./.exec(ref(m[2])?.figure ?? "")?.[1];
    if (of && of !== m[1]) add(m[0], m.index!);
  }
  // "Bookings database costs {{the whole design's total}}"
  if ((ctx.nodes?.size ?? 0) > 1) for (const [id, label] of ctx.nodes!) for (const m of prose.matchAll(new RegExp(String.raw`(?:\{\{\s*node:${esc(id)}\s*\}\}|${label.length > 3 ? `(?<![\w-])${esc(label)}(?![\w-])` : "$^"})\**${ALONE}\s+(?:costs?|takes?|is\s+billed|comes\s+to)(?:,\s+(?:alone|by\s+itself|on\s+its\s+own),)?${FILL}${T}|\bthe\s+(?:${PART})\s+(?:alone|by\s+itself|on\s+its\s+own)\s+(?:costs?|takes?|adds?|is)${FILL}${T}`, "gi"))) {
    const t = ref(m[1] ?? m[2]), before = prose.slice(Math.max(0, m.index! - 60), m.index).split(/[.;:,!?\n]/).pop()!;
    if (t?.kind === "figure" && /^(?:total\.cost|path\.)/.test(t.figure ?? "") && !/\b(?:keep\w*|swap\w*|with|without|replac\w*|resiz\w*|remov\w*|and|for|mov\w+|front\s+of|ahead\s+of|to|on|of|from|design)\b/i.test(before)) add(m[0], m.index!);
  }
  const info = ctx.runInfo ? [...ctx.runInfo] : [];
  const named = (alias: string, label: string) => `(?:\\{\\{\\s*run:${esc(alias)}\\s*\\}\\}|${label.length > 3 ? `${esc(label)}|` : ""}\\b(?:run|option)\\s+${esc(alias)}\\b|\\{\\{\\s*verdict:${esc(alias)}\\s*\\}\\})`;
  const only = (label: string) => info.filter(([, r]) => r.label.toLowerCase().includes(label.toLowerCase())).length === 1;
  const cheapest = Math.min(...info.map(([a, r]) => (ctx.runs.get(a) === "FEASIBLE" ? r.cost ?? Infinity : Infinity)));
  for (const [alias, r] of info) {
    const who = named(alias, only(r.label) ? r.label : "");
    for (const m of prose.matchAll(new RegExp(`${who}${HAS}${T}`, "gi"))) {
      const t = ref(m[1]);
      if (t?.kind === "figure" && t.run && t.run !== alias) add(m[0], m.index!);
    }
    for (const m of prose.matchAll(new RegExp(`${who}\\**\\s+is\\s+(?:by\\s+far\\s+)?the\\s+(?:cheapest|least\\s+expensive)\\b`, "gi")))
      if (Number.isFinite(cheapest) && isCheaper(cheapest, r.cost)) add(m[0], m.index!);
    if (ctx.recommended !== undefined && ctx.recommended !== alias)
      for (const m of prose.matchAll(new RegExp(`\\b(?:(?:I|we)\\s+recommend|recommended(?:\\s+option)?(?:\\s+is|:)|(?:go|choose|pick)\\s+(?:with|for)?)\\s*\\**(?:the\\s+)?${who}`, "gi")))
        if (!TURNED.test(prose.slice(0, m.index))) add(m[0], m.index!);
  }

  // whose total or path time it is, when the options hold different kinds of part: "with DynamoDB the total is {{the SQL design's}}"
  if (ctx.runInfo && info.length > 1) {
    const runsWith = KINDS.map(([type, words]) => ({ words, runs: new Set(info.filter(([, r]) => r.types?.includes(type)).map(([a]) => a)) })).filter((k) => k.runs.size > 0 && k.runs.size < info.length);
    for (const s of runsWith.length ? prose.matchAll(/[^!?\n]+?(?:[.!?](?=\s|$)|$|\n)/g) : []) {
      const text = s[0];
      type Mention = { at: number; end: number; runs: Set<string> | null; short: boolean };
      const said: Mention[] = [];
      for (const k of runsWith) for (const m of text.matchAll(new RegExp(`(?<![\\w-])(?:${k.words})`, "gi"))) {
        const before = text.slice(0, m.index).split(/[,;:]/).pop()!;
        const none = /\b(?:without|no|not|avoid\w*|skip\w*|drop\w*|leav\w+|from|away\s+from)\b[^,;:{}]{0,30}$/i.test(before);
        said.push({ at: m.index!, end: m.index! + m[0].length, runs: none ? null : k.runs, short: /\b(?:rather\s+than|instead\s+of|unlike|than|against|versus|vs\.?|compared\s+(?:with|to))\b/i.test(before) });
      }
      if (!said.length) continue;
      // the design as it is, or another option by name: what was said of a kind of part before does not carry over it
      for (const m of text.matchAll(/\b(?:current|existing|today|as\s+it\s+(?:is|stands)|same\s+parts|resiz\w+|keep(?:s|ing)?|otherwise|the\s+other|against|versus|vs\.?|rather\s+than|instead\s+of|than|compared\s+(?:with|to)|down\s+from|up\s+from|from)\b|\{\{\s*(?:run|verdict):/gi)) said.push({ at: m.index!, end: m.index! + m[0].length, runs: null, short: false });
      said.sort((a, b) => a.at - b.at);
      const kindAt = (i: number, j: number) => said.find((x) => x.runs && x.at >= i && x.at <= j);
      for (const m of text.matchAll(new RegExp(T, "g"))) {
        const t = ref(m[1]);
        if (!t || !whole(t) || !t.run) continue;
        const after = m.index! + m[0].length;
        // "{{x}} for DynamoDB", "from {{x}} to {{y}} when you move to NoSQL"
        const link = /^\**\s+(?:a\s+month\s+)?(?:for|with|on|using)\s+(?:the\s+|a\s+)?/i.exec(text.slice(after)), next = link ? kindAt(after + link[0].length, after + link[0].length + 12) : undefined;
        const move = /\bfrom\s+\**\{\{[^{}]*\}\}\**[^.;{}]{0,20}\bto\s+\**$/i.test(text.slice(0, m.index)) ? /^\**[^.;{}]{0,20}\b(?:when|if|after|once|by|with|on)\b[^.;{}]{0,30}?/i.exec(text.slice(after)) : null;
        const moved = move ? kindAt(after, after + 60) : undefined;
        const last = said.filter((x) => x.end <= m.index!).pop();
        const carried = last?.runs && !(last.short && /[,;:]/.test(text.slice(last.end, m.index))) ? last : undefined;
        const of = next ?? moved ?? carried;
        if (of?.runs && !of.runs.has(t.run)) add(text.slice(Math.min(of.at, m.index!), Math.max(of.end, after)), s.index! + Math.min(of.at, m.index!));
      }
      // "NoSQL is the cheapest option"
      for (const k of runsWith) for (const m of text.matchAll(new RegExp(`(?<![\\w-])(?:${k.words})\\w*(?:\\s+(?:option|design|version|store|database|layout))?\\s+(?:is|would\\s+be|works\\s+out|comes\\s+out)\\s+(?:by\\s+far\\s+)?(?:the\\s+)?(?:cheapest|least\\s+expensive)\\b`, "gi")))
        if (Number.isFinite(cheapest) && !HEDGED.test(m[0]) && ![...k.runs].some((a) => ctx.runs.get(a) === "FEASIBLE" && !isCheaper(cheapest, info.find(([x]) => x === a)![1].cost ?? Infinity))) add(m[0], s.index! + m.index!);
    }
    // "both options cost the same", when their totals differ
    const costs = info.filter(([a]) => a !== "base").map(([, r]) => r.cost).filter((x): x is number => x !== null);
    if (costs.length > 1 && !alike(costs, 0.005))
      for (const m of prose.matchAll(/\b(?:both|all|every|each|either|the\s+two)\b[^.!?\n{}]{0,30}\bcosts?\s+(?:(?:about|exactly|roughly|nearly|just|much)\s+)?(?:the\s+same|as\s+much\s+as\s+each\s+other|alike)\b/gi)) if (!HEDGED.test(m[0])) add(m[0], m.index!);
  }

  // "DynamoDB costs {{the total of a run without it}}"
  if (ctx.runInfo) for (const [type, words] of KINDS) for (const m of prose.matchAll(new RegExp(String.raw`\b(?:${words})\b(?:\s+(?:option|design|version|variant|layout))?${HAS}${T}`, "gi"))) {
    const t = ref(m[1]), r = t?.kind === "figure" && /^(?:total|path)\./.test(t.figure ?? "") ? ctx.runInfo.get(t.run ?? "") : undefined;
    if (r?.types && !r.types.includes(type)) add(m[0], m.index!);
  }

  // "the cache is {{how full the database is}}": a kind of part beside the figure of a part of another kind
  if (ctx.runInfo) for (const [type, words] of KINDS) for (const m of prose.matchAll(new RegExp(String.raw`(?<![\w-])(?:the|a|its)\s+(?:${words})\s+(?:is|runs|sits|works|costs|stands)${FILL}${T}`, "gi"))) {
    const t = ref(m[1]), of = /^node\.([^.]+)\./.exec(t?.figure ?? "")?.[1], kind = of ? ctx.runInfo.get(t?.run ?? "")?.kinds?.get(of) : undefined;
    if (kind && kind !== type) add(m[0], m.index!);
  }

  // the verdict of one run beside a figure of another: "{{verdict:b}} at {{a figure of run a}}"
  for (const m of prose.matchAll(new RegExp(String.raw`\{\{\s*verdict:([^{}\s]+)\s*\}\}\**\s*(?:,|:|\(|at|for|with|and\s+costs|and\s+takes|costing|taking)\s*\**(?:a\s+total\s+of\s+|a\s+total\s+cost\s+of\s+)?${T}`, "gi"))) {
    const t = ref(m[2]);
    if (t?.kind === "figure" && t.run && t.run !== m[1]) add(m[0], m.index!);
  }
  // "At {{a figure of api1}}, {{node:db1}} is the busiest": the part a figure introduces is the part it belongs to
  const partNames = new Map<string, string>();
  for (const [id, label] of ctx.nodes ?? []) if (label.length > 2 && ![...partNames.values()].includes(label.toLowerCase())) partNames.set(id, label.toLowerCase());
  const partAt = (s: string): string | null => { const tok = /^\{\{\s*node:([^{}\s]+)\s*\}\}/.exec(s); if (tok) return tok[1]; const low = s.toLowerCase(); return [...partNames].find(([, l]) => low.startsWith(l))?.[0] ?? null; };
  for (const m of prose.matchAll(new RegExp(String.raw`\b(?:at|with)\s+\**${T}\**(?:\s+(?:of\s+its\s+capacity|used|full|busy))?,\s+(?:the\s+)?\**`, "gi"))) {
    const of = /^node\.([^.]+)\./.exec(ref(m[1])?.figure ?? "")?.[1], who = partAt(prose.slice(m.index! + m[0].length));
    // in a list ("{{node:db1}} at {{its cost}}, {{node:lb1}} at …") the figure belongs to the part before it
    const before = prose.slice(0, m.index).replace(/[\s*]+$/, "").toLowerCase(), listed = !!of && (new RegExp(`\\{\\{\\s*node:${esc(of.toLowerCase())}\\s*\\}\\}$`).test(before) || (partNames.has(of) && before.endsWith(partNames.get(of)!)));
    if (of && who && of !== who && !listed) add(m[0], m.index!);
  }
  // "the Booking API runs at {{a figure of db1}}": a part named by its label right before the figure, as by its token above
  for (const m of prose.matchAll(new RegExp(`${HAS}${T}`, "gi"))) {
    const of = /^node\.([^.]+)\./.exec(ref(m[1])?.figure ?? "")?.[1], before = prose.slice(0, m.index).toLowerCase().replace(/\*+$/, "");
    const who = [...partNames].filter(([, l]) => before.endsWith(l)).sort((a, b) => b[1].length - a[1].length)[0]?.[0];
    if (of && who && of !== who) add(m[0], m.index!);
  }
  if (ctx.runInfo?.size) for (const m of prose.matchAll(/\s+(?:is|runs|remains|stays)\s+(?:by\s+far\s+)?(?:the\s+)?(?:busiest|fullest|most\s+(?:heavily\s+)?(?:loaded|used))\b/gi)) {
    const before = prose.slice(0, m.index).replace(/\*+$/, ""), tok = /\{\{\s*node:([^{}\s]+)\s*\}\}$/.exec(before)?.[1] ?? [...partNames].find(([, l]) => before.toLowerCase().endsWith(l))?.[0];
    const tops = [...ctx.runInfo.values()].flatMap((r) => r.busiest ?? []);
    if (tok && tops.length && !tops.includes(tok)) add(`${tok}${m[0]}`, m.index!);
  }

  // "NoSQL is cheaper than …" is a figure left out: the difference must be cited in the same sentence, the right way round
  const PRED = /\b(?:(?:is|are|was|be|works?\s+out|comes?\s+out|turns?\s+out|becomes?|gets?|stays?|proves?)\s+(?:\w+\s+)?(cheaper|dearer|costlier|less\s+expensive|more\s+expensive|faster|slower)|costs?\s+(less|more)|(cheaper|dearer|costlier|faster|slower)\s+than)\b/gi;
  // "The relational option is cheaper", "NoSQL costs more", when the text cites the difference in cost between a run with
  // that kind of part and one without it, and while no other option shown says otherwise
  const citedCheaper = (sentence: string, m: RegExpMatchArray) => {
    const lead = sentence.slice(0, m.index), type = KINDS.find(([, words]) => new RegExp(`^\\W*(?:the\\s+)?(?:${words})\\w*(?:\\s+(?:option|design|version|database|store))?\\**\\s*$`, "i").test(lead))?.[0];
    const less = /^(?:is\s+(?:cheaper|less\s+expensive)|costs?\s+less)$/i.test(m[0]), more = /^(?:is\s+(?:dearer|costlier|more\s+expensive)|costs?\s+more)$/i.test(m[0]);
    if (!type || !(less || more) || /^\s+than\b/i.test(sentence.slice(m.index! + m[0].length))) return false;
    const has = (r?: RunInfo) => !!r?.types?.includes(type), dearer = (x?: RunInfo, y?: RunInfo) => x?.cost != null && y?.cost != null && (less ? isCheaper(x.cost, y.cost) : isCheaper(y.cost, x.cost)), options = info.filter(([a]) => a !== "base").map(([, r]) => r);
    if (!options.filter(has).every((x) => options.every((y) => has(y) || dearer(x, y)))) return false;
    return [...prose.matchAll(new RegExp(T, "g"))].some((x) => {
      const t = ref(x[1]), [p, q] = t?.kind === "comparison" && t.figure === "total.cost" ? (t.run ?? "").split("→").map((a) => ctx.runInfo!.get(a)) : [];
      return (has(p) && !has(q) && dearer(p, q)) || (has(q) && !has(p) && dearer(q, p));
    });
  };
  if (ctx.runInfo) for (const s of prose.matchAll(/[^!?\n]+?(?:[.!?](?=\s|$)|$|\n)/g)) for (const m of s[0].matchAll(PRED)) {
    if (HEDGED.test(s[0].slice(0, m.index! + m[0].length))) continue;
    // how a kind of price works, not what this design costs: "a write-heavy load costs more there"
    if (m[2] && /\b(?:a|any)\s+(?:[\w-]+\s+){0,2}(?:load|workload|pattern)\s+$/i.test(s[0].slice(0, m.index))) continue;
    const w = (m[1] ?? m[2] ?? m[3]).toLowerCase(), time = /faster|slower/.test(w), down = /cheaper|less|faster/.test(w);
    const cited = [...s[0].matchAll(new RegExp(T, "g"))].map((x) => ref(x[1])).filter((t): t is TokenRef => !!t && (time ? TIME : MONEY).has(t.unit ?? ""));
    const diffs = cited.filter((t) => t.kind === "comparison"), runs = new Set(cited.filter((t) => t.kind === "figure").map((t) => t.run));
    // two runs' own figures side by side show the difference too
    if (!diffs.length && runs.size < 2) { if (!citedCheaper(s[0], m)) add(m[0], s.index! + m.index!); }
    else if (diffs.length && diffs.every((t) => typeof t.value === "number" && (down ? t.value > 0 : t.value < 0)) && !new RegExp(`\\b(?:${down ? RISE : FALL})\\b`, "i").test(s[0].replace(m[0], ""))) add(m[0], s.index! + m.index!);
  }

  // a claim to pass or to cope is held against the runs its own sentence cites
  const maxPeak = Math.max(0, ...info.map(([, r]) => r.peak ?? 0));
  const PASS = /\b(?:pass(?:es|ed)?|meets?|satisf(?:y|ies))\s+(?:every|all|each)\b/i, COPE = /\b(?:cop(?:es?|ed|ing)\s+with|handles?|carr(?:y|ies)|absorbs?|withstands?|survives?|keeps?\s+up\s+with|takes?|holds?\s+(?:up\s+)?(?:under|against|through|during|at|in))\s+(?:the\s+|this\s+|that\s+)?(?:whole\s+|full\s+|entire\s+)?(?:surge|load|peaks?|traffic|spikes?)\b/i;
  for (const s of prose.matchAll(/[^!?\n]+?(?:[.!?](?=\s|$)|$|\n)/g)) {
    const cited = new Set<string>();
    for (const m of s[0].matchAll(new RegExp(T, "g"))) { const v = /^(?:verdict|run):(.+)$/.exec(m[1])?.[1] ?? (ref(m[1])?.kind === "figure" ? ref(m[1])!.run : undefined); if (v) cited.add(v); }
    for (const [alias, r] of info) if (new RegExp(named(alias, only(r.label) ? r.label : ""), "i").test(s[0])) cited.add(alias);
    if (/\b(?:not\s+resized|unresized|without\s+(?:any\s+)?resizing)\b/i.test(s[0])) for (const [alias, r] of info) if (/not resized/i.test(r.label)) cited.add(alias);
    if (/\b(?:current|existing|present|today['’]s)\s+(?:design|sizes?|setup|parts|layout)\b|\bas\s+it\s+(?:stands|is)\b/i.test(s[0]) && ctx.runs.has("base")) cited.add("base");
    const pass = PASS.exec(s[0]), cope = COPE.exec(s[0]);
    if (pass && !HEDGED.test(s[0].slice(0, pass.index).replace(/\bnot\s+resized\b/gi, "")) && cited.size && [...cited].every((a) => ctx.runs.get(a) !== undefined && ctx.runs.get(a) !== "FEASIBLE")) add(pass[0], s.index! + pass.index);
    if (cope && !HEDGED.test(s[0].slice(0, cope.index)) && cited.size && [...cited].every((a) => { const r = ctx.runInfo?.get(a); return !!r && (r.failed.includes("capacity") || (/surge|spike/i.test(cope[0]) && r.peak !== undefined && r.peak < maxPeak)); })) add(cope[0], s.index! + cope.index);
  }

  for (const s of prose.matchAll(/[^.!?\n]+/g)) {
    // "at the surge it costs {{the total at normal traffic}}"
    const at = /\b(?:at|during|under|in|for)\s+(?:the\s+|this\s+|that\s+|a\s+)?(?:surge|spike)\b/i.exec(s[0]);
    // the same, when nothing was run at a surge at all
    if (at && !HEDGED.test(s[0]) && info.length && maxPeak <= 1 && [...s[0].matchAll(new RegExp(T, "g"))].some((m) => { const t = ref(m[1]); return t?.kind === "figure" && whole(t); })) add(at[0], s.index! + at.index);
    if (at && !/\b(?:today|now|current(?:ly)?|normal|without|before|against|from|than|versus|instead)\b/i.test(s[0])) for (const m of s[0].matchAll(new RegExp(T, "g"))) {
      const t = ref(m[1]), r = t?.kind === "figure" && /^(?:total|path)\./.test(t.figure ?? "") ? ctx.runInfo?.get(t.run ?? "") : undefined;
      if (r?.peak !== undefined && r.peak < maxPeak) add(at[0], s.index! + at.index);
    }
    // a billing mode beside the total of the other one, in the same clause
    for (const c of s[0].matchAll(/[^:;]+/g)) {
      const peaks = /\b(?:only|just)\b[^,;]{0,40}\b(?:peaks?|peak\s+hours)\b|\bpeaks?\s+(?:hours\s+)?(?:only|alone)\b/i.test(c[0]), always = /\b(?:all\s+month|always\s+on|around\s+the\s+clock|the\s+whole\s+month|permanently)\b/i.test(c[0]);
      if (peaks !== always) for (const m of c[0].matchAll(new RegExp(T, "g"))) { const f = ref(m[1])?.figure ?? ""; if (f === (peaks ? "total.cost.always" : "total.cost.during_peak")) add(m[0], s.index! + c.index! + m.index!); }
    }
    // "db1 is overloaded in every design", when some design has nothing overloaded
    const over = /\b(?:overloaded|saturated|too\s+full|over\s+(?:its|their)\s+limits?|runs?\s+out\s+of\s+capacity|cannot\s+keep\s+up)\b/i.exec(s[0]);
    if (over && /\b(?:every|all|both|each|any|either)\s+(?:of\s+the\s+)?(?:designs?|options?|runs?|cases?|variants?|layouts?)\b/i.test(s[0]) && !HEDGED.test(s[0]) && info.length && !info.every(([, r]) => r.failed.includes("capacity"))) add(over[0], s.index! + over.index);
    // a passing verdict beside words that say it fails, a named part called too full, or a budget called broken, that is not
    const verdict = /\{\{\s*verdict:([^{}\s]+)\s*\}\}/.exec(s[0]), fails = /\b(?:(?:the\s+|this\s+)?(?:design|option|layout|it)\s+(?:fails?|does\s+not\s+(?:pass|work)|cannot\s+cope)|(?:breaks?|(?:is|are|goes|runs|comes(?:\s+in)?|sits|lands)\s+(?:well\s+|just\s+|far\s+|slightly\s+)?(?:over|above|beyond|past))\s+(?:the|its|your)\s+(?:stated\s+|monthly\s+)?(?:\**\{\{[^{}]*\}\}\**\s+)?(?:budget|latency\s+limit))\b/i.exec(s[0]);
    const soft = /\b(?:not|never|no|none|neither|nothing|would|could|might|may|if|unless|until|without|once|when)\b/i;
    if (fails && !soft.test(s[0].slice(0, fails.index)) && verdict && (s[0].match(/\{\{\s*verdict:/g) ?? []).length === 1 && ctx.runs.get(verdict[1]) === "FEASIBLE") add(fails[0], s.index! + fails.index);
    else if (fails && /budget|limit/i.test(fails[0]) && !soft.test(s[0].slice(0, fails.index)) && info.length && !info.some(([, r]) => r.failed.includes(/budget/i.test(fails[0]) ? "budget" : "latency"))) add(fails[0], s.index! + fails.index);
    if (over && !soft.test(s[0]) && info.length && info.every(([, r]) => r.full)) {
      const lead = s[0].slice(0, over.index).replace(/\s+(?:is|are|gets?|becomes?|runs?|goes)\s*$/i, "").replace(/\*+$/, "").trimEnd();
      const id = /\{\{\s*node:([^{}\s]+)\s*\}\}$/.exec(lead)?.[1] ?? [...partNames].find(([, l]) => lead.toLowerCase().endsWith(l))?.[0];
      if (id && !info.some(([, r]) => r.full!.includes(id))) add(over[0], s.index! + over.index);
      // "the database is overloaded", when no part of that kind is
      const kind = id ? undefined : KINDS.find(([, words]) => new RegExp(`(?<![\\w-])(?:the|its|your)\\s+(?:${words})$`, "i").test(lead))?.[0] ?? (/\b(?:the|its|your)\s+(?:database|store)$/i.test(lead) ? "datastore" : undefined);
      const of = (r: RunInfo) => [...(r.kinds ?? [])].filter(([, t]) => t === kind || getType(t)?.role === kind).map(([n]) => n);
      if (kind && info.some(([, r]) => of(r).length) && !info.some(([, r]) => of(r).some((n) => r.full!.includes(n)))) add(over[0], s.index! + over.index);
    }
    // "nothing has to change for the surge", when the design as it is does not carry it
    const idle = /\b(?:(?:do|does|would)\s*(?:not|n['’]t)\s+(?:need|have)\s+to\s+(?:change|do|add|resize)\s+(?:anything|a\s+thing|any\s+part)|no\s+(?:changes?|resizing|action)\s+(?:is|are)\s+(?:needed|required|necessary)|nothing\s+(?:needs|has)\s+to\s+(?:change|be\s+(?:changed|done))|no\s+need\s+to\s+(?:change|resize|add)\s+anything)\b/i.exec(s[0]);
    if (idle) {
      const asked = maxPeak > (ctx.runInfo?.get("base")?.peak ?? 0) && /\b(?:surge|spike|peak|growth|traffic)\b/i.test(s[0]);
      const as = info.filter(([a, r]) => (asked ? /not resized/i.test(r.label) : a === "base"));
      if (as.length ? as.some(([a]) => ctx.runs.get(a) !== "FEASIBLE") : asked) add(idle[0], s.index! + idle.index);
    }
  }

  const failed = [...ctx.runs.values()].filter((v) => v !== "FEASIBLE").length;
  for (const s of prose.matchAll(/[^.!?\n]+/g)) {
    // "all designs pass", when one of them does not
    const all = /\b(?:all|every|each)\s+(?:one\s+)?(?:of\s+)?(?:(?:the|these|them|our)\s+)?(?:designs?|options?|runs?|variants?|layouts?|them)?\s*(?:here\s+|shown\s+)?(?:pass(?:es)?|works?|(?:is|are)\s+(?:fine|good|ok(?:ay)?|safe))\b/i.exec(s[0]);
    if (all && failed && !HEDGED.test(s[0].slice(0, all.index + all[0].length))) add(all[0], s.index! + all.index);
    // "strongly consistent" of a part that is not
    const strong = /\bstrong(?:ly)?[\s-]+consisten(?:t|cy)\b/i.exec(s[0]);
    // a "not" or a "would" counts in the promise's own clause: "…, so nothing is lost" takes nothing back
    const clause = strong ? `${s[0].slice(0, strong.index)}${s[0].slice(strong.index).split(/[,;:]|\bso\b/)[0]}` : "";
    if (strong && !HEDGED.test(clause) && !/\b(?:gives?\s+up|gave\s+up|los(?:es?|ing)|loss|trades?|needs?|requires?|keeps?\s+the)\b/i.test(s[0].slice(0, strong.index))) {
      // a part that is taken out is not the one the promise is about
      const parts = [...s[0].matchAll(/(?<!\b(?:remov(?:e|ed|ing)|without|dropp?(?:ing|ed)?|taking\s+out)\s+)\{\{\s*node:([^{}\s]+)\s*\}\}/gi)].map((m) => m[1]);
      if ((parts.length && ctx.weak && parts.every((p) => ctx.weak!.has(p))) || new RegExp(String.raw`\b(?:nosql|dynamo\w*|document\s+(?:store|database)|cache|redis|queue|broker|kafka)\b[^,;]{0,40}$`, "i").test(s[0].slice(0, strong.index).replace(/\b(?:instead\s+of|rather\s+than|unlike|than|from|over|off|leaving|replac(?:es?|ing))\s+(?:the\s+|a\s+)?[\w-]+(?:\s+(?:database|db|store|table))?/gi, " "))) add(strong[0], s.index! + strong.index);
    }
  }

  // "at normal traffic the design costs {{the total at the surge}}"
  for (const s of prose.matchAll(/[^.!?\n]+/g)) {
    const at = /\b(?:at|under|in|with)\s+(?:the\s+|its\s+)?(?:normal|everyday|usual|ordinary|quiet|today['’]s)\s+(?:traffic|load|times|demand)\b/i.exec(s[0]), base = ctx.runInfo?.get("base")?.peak;
    if (at && base !== undefined && !/\b(?:surge|spike|peak|against|versus|than|from|while|but|resiz\w+|sized)\b/i.test(s[0])) for (const m of s[0].matchAll(new RegExp(T, "g"))) {
      const t = ref(m[1]), r = t?.kind === "figure" && /^(?:total|path)\./.test(t.figure ?? "") ? ctx.runInfo!.get(t.run ?? "") : undefined;
      if (r?.peak !== undefined && r.peak > base) add(at[0], s.index! + at.index);
    }
  }
  // "staying relational means paying {{+…}} more": a difference is what the other option costs on top, not the one kept
  for (const m of prose.matchAll(new RegExp(`\\b(?:stay(?:ing|s)?|keep(?:ing|s)?|stick(?:ing|s)?)\\b[^.;{}\\n]{0,80}\\b(?:costs?|pay(?:ing|s)?|adds?|means?)\\b[^.;{}\\n]{0,30}${T}\\**\\s+(?:more|extra|dearer|higher|on\\s+top)\\b`, "gi"))) {
    const t = ref(m[1]);
    if (t?.kind === "comparison" && typeof t.value === "number" && t.value > 0 && !TURNED.test(prose.slice(0, m.index))) add(m[0], m.index!);
  }
  // money or time claimed for a kind of part with no figure beside it: held against the designs that have one
  if (ctx.runInfo && info.length > 1) for (const [type, words] of KINDS) {
    const passing = info.filter(([a]) => ctx.runs.get(a) === "FEASIBLE" && !/not resized/i.test(ctx.runInfo!.get(a)!.label)), have = (r: RunInfo) => !!r.types?.includes(type);
    const least = (l: [string, RunInfo][]) => Math.min(...l.map(([, r]) => r.cost ?? Infinity)), mine = least(passing.filter(([, r]) => have(r))), rest = least(passing.filter(([, r]) => !have(r)));
    if (!Number.isFinite(rest) || !info.some(([, r]) => have(r))) continue;
    const subject = `(?<![\\w-])(?:${words})\\w*(?:\\s+(?:option|design|version|variant|store|database))?`;
    const saves = isCheaper(mine, rest) ? null : new RegExp(`${subject}\\**\\s+(?:would\\s+|will\\s+|also\\s+)?(?:saves?\\s+(?:you\\s+)?(?:money|cost|on\\s+(?:the\\s+)?(?:bill|cost))|(?:reduces?|lowers?|cuts?|trims?|shrinks?)\\s+(?:the\\s+|your\\s+|its\\s+)?(?:monthly\\s+|total\\s+)?(?:bill|costs?|spend(?:ing)?)|pays?\\s+for\\s+itself)\\b|${subject},\\s+(?:which\\s+is\\s+)?(?:by\\s+far\\s+)?the\\s+(?:cheapest|least\\s+expensive)\\b`, "gi");
    if (saves) for (const m of prose.matchAll(saves)) if (!HEDGED.test(m[0]) && !TURNED.test(prose.slice(0, m.index))) add(m[0], m.index!);
    // "I recommend moving to DynamoDB", when the design recommended has none
    const pick = ctx.recommended ? ctx.runInfo.get(ctx.recommended) : undefined;
    if (pick?.types && !have(pick) && info.some(([a, r]) => a !== "base" && have(r))) for (const m of prose.matchAll(new RegExp(`\\b(?:(?:I|we)\\s+(?:would\\s+)?recommend|recommendation\\s+is|best\\s+(?:choice|option)\\s+is|(?:go|choose|pick)\\s+(?:with|for)?)\\s*\\**(?:(?:to\\s+)?(?:mov(?:e|ing)|switch(?:ing)?|migrat(?:e|ing)|chang(?:e|ing)|us(?:e|ing)|adopt(?:ing)?|add(?:ing)?)\\s+(?:to\\s+)?)?(?:the\\s+|a\\s+|an\\s+)?(?:${words})(?!\\w*\\s+(?:only\\s+)?(?:if|when|once|unless|where)\\b)`, "gi")))
      if (!TURNED.test(prose.slice(0, m.index)) && !/\b(?:against|instead|rather|away)\b/i.test(m[0])) add(m[0], m.index!);
  }
  // "both options have the same latency", when their worst paths differ
  const times = info.filter(([a]) => a !== "base").map(([, r]) => r.time).filter((x): x is number => typeof x === "number");
  if (times.length > 1 && !alike(times, 0.01))
    for (const m of prose.matchAll(/\b(?:both|all|every|each|either|the\s+two)\b[^.!?\n{}]{0,30}\b(?:(?:have|has|share)\s+(?:about\s+|exactly\s+|roughly\s+)?the\s+same\s+(?:latency|response\s+times?|speed|delay)|(?:are|is)\s+(?:equally|just\s+as)\s+fast|take\s+(?:about\s+|exactly\s+)?the\s+same\s+time)\b/gi)) if (!HEDGED.test(m[0])) add(m[0], m.index!);
  // the limit that was set is not what was measured; a month's bill is not the price of a copy or of a booking; how full a
  // part is promises no uptime; and arithmetic on a figure is a figure the engine never gave
  each(`\\b(?:latency|response[\\s-]time)\\s+(?:limit|target)\\**\\s+(?:is|was|of|at|stands\\s+at)\\s*:?\\s*\\**${T}`, (t) => !/^input\./.test(t.figure ?? ""));
  each(`\\b(?:each|every|one|a|per)\\s+(?:replica|copy|machine|instance|server|node|container)\\s+(?:costs?|is|adds?|comes\\s+to)${FILL}${T}`, (t) => t.kind === "figure" && MONEY.has(t.unit ?? ""));
  each(`${T}\\**\\s+(?:uptime|availability|durability|reliability)\\b`, (t) => !/availab|reliab/.test(t.figure ?? ""));
  each(`${T}\\**\\s+(?:apiece|each(?!\\s+month)|a\\s+piece)\\b`, (t) => MONEY.has(t.unit ?? ""));
  each(`\\b(?:(?:design|option|system|layout|it)\\s+(?:costs?|comes\\s+to)|(?:cost|bill|price|total)\\s+(?:is|of|comes\\s+to))\\s+\\**${T}\\**(?!\\s+(?:a\\s+month\\s+)?(?:more|less|extra|higher|lower|dearer|cheaper|on\\s+top|over|under|above|below))`, (t) => t.kind === "comparison" && MONEY.has(t.unit ?? ""));
  each(`${T}\\**[ ]*(?:squared|cubed|(?:[-−–+×*/÷]|plus|minus|times|divided[ ]+by|multiplied[ ]+by)[ ]*\\**\\{\\{)`, () => true);

  // a change of store or of parts always has work behind it: the trade-offs name it, so no sentence may deny it
  for (const m of prose.matchAll(/\bnothing\s+(?:to\s+|needs\s+to\s+be\s+)(?:migrated?|rewrit(?:e|ten)|moved?|port(?:ed)?)\b/gi)) add(m[0], m.index!);
  for (const m of prose.matchAll(/\b(?:no|zero|without(?:\s+any)?|never\s+needs?)\s+(?:(?:data|schema|code|application|extra|real)\s+(?:or\s+(?:code|data|schema)\s+)?)?(?:migrations?|code\s+changes?|schema\s+changes?|rewrites?|downtime|changes?\s+to\s+(?:the\s+|your\s+)?code)\b/gi)) add(m[0], m.index!);
  // "both options break the budget", "neither misses the latency limit": held against each option's own check
  const others = ctx.listed ? info.filter(([a]) => ctx.listed!.includes(a)) : info.filter(([a]) => a !== "base"), judged = others.length > 1 ? others : info;
  if (judged.length > 1) for (const m of prose.matchAll(/\b(both|all|every|each|neither|none)\b[^.!?\n{}]{0,30}?\b(break|breaks|broke|exceeds?|miss(?:es)?|blow|blows|fails?|go(?:es)?\s+over|stays?\s+(?:within|under)|fits?|meets?|keeps?\s+(?:to|within))\s+(?:the\s+|its\s+|your\s+|their\s+)?(?:stated\s+|monthly\s+)?(budget|latency\s+limit|response[\s-]time\s+limit)\b/gi)) {
    const bad = !/^(?:stay|fit|meet|keep)/i.test(m[2]), none = /^(?:neither|none)/i.test(m[1]), id = /budget/i.test(m[3]) ? "budget" : "latency";
    if (!judged.every(([, r]) => (r.failed.includes(id) === bad) !== none)) add(m[0], m.index!);
  }

  // claims to pass, in words, when every design shown fails that check
  const failing = info.map(([, r]) => r), verdicts = [...ctx.runs.values()];
  if (verdicts.length)
    for (const s of prose.matchAll(/[^.!?\n]+/g)) for (const c of CLAIMS) {
      const m = c.re.exec(s[0]);
      if (m && c.false(failing, verdicts) && !HEDGED.test(s[0].slice(0, m.index))) add(m[0], s.index! + m.index);
    }
  // ---- a claim about which option does what, held against the options themselves ----
  // money, time or a share is no factor, and how full a part is is not how far it stands from its limit
  each(`${T}\\**[ ]*(?:x|×|times|-?fold)(?![\\w-])`, (t) => MONEY.has(t.unit ?? "") || TIME.has(t.unit ?? "") || t.unit === "percent");
  each(`${T}\\**\\s+(?:below|under|short\\s+of|away\\s+from|from|above|over|beyond|past)\\s+(?:its|the|their)\\s+(?:own\\s+)?(?:limit|capacity|ceiling|maximum)\\b`, fullness);
  // "each booking costs {{a month's total}}": a price for one of anything the design handles
  each(`\\b(?:each|every|one|a\\s+single)\\s+(?!month|option|design|part|replica|copy|machine|run|change|step|way|of\\b)[a-z]+\\s+(?:costs?|is\\s+billed|comes\\s+to)${FILL}${T}`, (t) => MONEY.has(t.unit ?? ""));
  const clauses = (re: RegExp, bad: (m: RegExpMatchArray) => boolean) => { for (const m of prose.matchAll(re)) if (bad(m)) add(m[0], m.index!); };
  // a cache or a copy can always be a moment behind
  clauses(new RegExp(String.raw`(?<![\w-])(?:cache|redis|read\s+(?:copy|copies|replicas?)|replicas?|nosql|dynamo\w*)\**\s+(?:will\s+|can\s+)?(?:never\s+(?:returns?|serves?|shows?|gives?|holds?|answers?\s+with|has|have)\s+(?:any\s+)?(?:old|stale|outdated|out[\s-]of[\s-]date)|always\s+(?:returns?|serves?|shows?|gives?|holds?|has|have)\s+(?:the\s+)?(?:latest|newest|current|fresh|up[\s-]to[\s-]date))\b`, "gi"), () => true);
  // "NoSQL lowers vendor lock-in", of a kind of part that ties a design to its vendor
  for (const [type, words] of KINDS) if (getType(type)?.attributes.vendor_lock_in === "high") clauses(new RegExp(`(?<![\\w-])(?:${words})\\w*\\**\\s+(?:also\\s+|would\\s+|will\\s+)?(?:lowers?|reduces?|cuts?|avoids?|removes?|eases?|(?:has|have|brings?|means?)\\s+(?:less|little|low(?:er)?|no))\\s+(?:the\\s+|your\\s+)?(?:vendor\\s+|cloud\\s+)?lock[\\s-]?in\\b`, "gi"), (m) => !HEDGED.test(m[0].replace(/\bno\s+(?=(?:vendor\s+)?lock)/i, "")));
  if (info.length) {
    const passes = (a: string) => ctx.runs.get(a) === "FEASIBLE", shown = ctx.listed ? info.filter(([a]) => ctx.listed!.includes(a)) : info;
    clauses(/\b(?:no|none\s+of\s+(?:the|these|those))\s+(?:single\s+)?(?:options?|designs?|runs?|layouts?|variants?)\s+(?:here\s+|shown\s+)?pass(?:es)?\b|\bnothing\s+(?:here\s+)?passes\b/gi, () => shown.some(([a]) => passes(a)));
    for (const [type, words] of KINDS) clauses(new RegExp(`\\bonly\\s+(?:the\\s+)?(?:${words})\\w*(?:\\s+(?:option|design|version|store|database))?\\**\\s+(?:passes|meets|works|fits|satisfies|copes)\\b`, "gi"), () => shown.some(([a, r]) => passes(a) && !!r.types && !r.types.includes(type)));
    // the design as it stands, called over a limit that it keeps
    const base = ctx.runInfo!.get("base"), AS_IS = String.raw`\b(?:(?:current|existing|present|today['’]s)\s+(?:design|setup|layout)|design\s+as\s+it\s+(?:is|stands))\**`;
    if (base) clauses(new RegExp(`${AS_IS}\\s+(?:is|goes|runs|sits|lands|comes\\s+in|breaks|exceeds|misses|blows)\\s+(?:already\\s+|well\\s+|just\\s+|far\\s+|slightly\\s+)?(?:(?:over|above|beyond|past)\\s+)?(?:the\\s+|its\\s+|your\\s+)?(?:stated\\s+|monthly\\s+)?(budget|latency\\s+limit|response[\\s-]time\\s+limit)\\b`, "gi"), (m) => !/\b(?:within|under|below|not)\b/i.test(m[0]) && !base.failed.includes(/budget/i.test(m[1]) ? "budget" : "latency"));
    clauses(/\b(?:is|are|goes|runs?|sits|lands|comes?\s+in)\s+(?:already\s+|well\s+|just\s+|far\s+|slightly\s+)?over\s+budget\b/gi, () => !info.some(([, r]) => r.failed.includes("budget")));
    // "the database is not overloaded", when it is in the design as it stands
    if (base?.full?.length) for (const s of prose.matchAll(/[^.!?\n]+/g)) {
      const m = /\s+(?:is|are|was)\s+(?:not|nowhere\s+near|far\s+from)\s+(?:yet\s+|being\s+)?(?:overloaded|saturated|too\s+full|over\s+(?:its|their)\s+(?:limit|capacity)|full)\b|\s+(?:has|have)\s+(?:plenty\s+of\s+|enough\s+|some\s+)?(?:room\s+to\s+spare|spare\s+(?:room|capacity)|headroom)\b/i.exec(s[0]);
      if (!m || /\b(?:resiz\w*|larger|bigger|after|then|once|with|sized|option|if|when|would|on|at)\b/i.test(s[0].slice(0, m.index)) || /\b(?:any\s*more|any\s+longer|after|once|with|if|when)\b/i.test(s[0].slice(m.index + m[0].length))) continue;
      const lead = s[0].slice(0, m.index).replace(/\*+$/, "").trimEnd(), id = /\{\{\s*node:([^{}\s]+)\s*\}\}$/.exec(lead)?.[1] ?? [...partNames].find(([, l]) => lead.toLowerCase().endsWith(l))?.[0];
      const kind = id ? undefined : KINDS.find(([, words]) => new RegExp(`(?<![\\w-])(?:the|its|your)\\s+(?:${words})$`, "i").test(lead))?.[0] ?? (/\b(?:the|its|your)\s+(?:database|store)$/i.test(lead) ? "datastore" : undefined);
      const of = id ? [id] : [...(base.kinds ?? [])].filter(([, t]) => t === kind || getType(t)?.role === kind).map(([n]) => n);
      if (of.length && of.every((n) => base.full!.includes(n))) add(m[0], s.index! + m.index);
    }
    // sizes alone against a change of parts: whose total it is, and which of them is the cheapest
    if (base?.types) {
      const same = [...base.types].sort().join(), changed = new Set(info.filter(([, r]) => r.types && [...r.types].sort().join() !== same).map(([a]) => a));
      const SIZES = String.raw`(?:resiz(?:ing|e)(?:\s+(?:alone|only|it|the\s+(?:same\s+)?(?:parts|design)))?|(?:the\s+)?same\s+parts|(?:keeping|staying\s+with)\s+(?:the\s+)?(?:design|same\s+parts|parts)|bigger\s+machines|more\s+(?:copies|machines|replicas))`;
      if (changed.size) {
        each(`\\b${SIZES}\\**\\s+(?:would\\s+)?(?:costs?|is|comes\\s+to|takes?)${FILL}${T}`, (t) => whole(t) && !!t.run && changed.has(t.run));
        const best = (alone: boolean) => Math.min(...info.filter(([a]) => passes(a) && (!ctx.listed || ctx.listed.includes(a)) && changed.has(a) !== alone).map(([, r]) => r.cost ?? Infinity));
        if (isCheaper(best(false), best(true))) clauses(new RegExp(`\\b(?:cheapest|least\\s+expensive)\\s+(?:route|way|option|fix|path|choice|answer|step|design)(?:\\s+(?:here|forward|to\\s+pass|that\\s+passes(?:\\s+every\\s+check)?))?\\s+is\\s+\\**(?:to\\s+|simply\\s+|just\\s+)*${SIZES}\\b|\\b${SIZES}\\**\\s+is\\s+(?:by\\s+far\\s+)?the\\s+(?:cheapest|least\\s+expensive)\\b`, "gi"), (m) => !HEDGED.test(m[0]));
      }
      // "at {{x}} the cache costs more than resizing at {{y}}"
      for (const m of prose.matchAll(new RegExp(String.raw`\b(?:at|for)\s+\**${T}\**,?\s+[^.!?\n{}]{0,50}?\b(costs?\s+more|costs?\s+less|is\s+(?:cheaper|dearer|more\s+expensive|less\s+expensive|faster|slower))\s+than\b[^.!?\n{}]{0,60}${T}`, "gi"))) {
        const x = ref(m[1]), y = ref(m[3]);
        if (x?.kind === "figure" && y?.kind === "figure" && x.unit === y.unit && typeof x.value === "number" && typeof y.value === "number" && (/less|cheaper|faster/i.test(m[2]) && !/more/i.test(m[2]) ? x.value >= y.value : x.value <= y.value)) add(m[0], m.index!);
      }
    }
  }
  const tools = { ctx, kinds: KINDS, ref, add, hedged: HEDGED, token: T, partNames };
  checkOptionClaims(prose, tools);
  checkDesignClaims(prose, tools);
  return out;
}
