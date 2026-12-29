// What a question asks, read by code: the traffic it names, the parts it means, and the kind of answer it wants. The
// model never supplies a number, so a level it may use comes from here.
import { MAX_PEAK_MULTIPLIER, checkStated, multipleInWords, parseRequirement, readNumber } from "@systemcraft/engine";
import { OTHER_PART_WORDS, PLAIN_NAMES, SPOKEN_NAMES, getType } from "@systemcraft/knowledge";
import type { Architecture, ScenarioStep } from "@systemcraft/shared";

/** The traffic multiple a question names ("4x surge", "2.5× peak", "6 times the traffic"), or null. Read by code, so
 *  the model never supplies a number: it picks the level by name from the tool's list. */
export function askedLevel(question: string): number | null {
  const about = /\b(?:traffic|load|requests?|rps|users?|demand|surges?|spikes?|peaks?|bursts?|volume|visitors?|orders?|bookings?|black\s+friday|sale|busy|busier|surviv\w*|handle|cope|carry|withstand|grow\w*|scale)\b/i;
  const all = [...question.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)\s*(?:x|×|times|-?fold)(?![a-z0-9])/gi)];
  for (const m of all) {
    // "2x cheaper", "a 2x bigger database", "5x more storage": a multiple of something other than the traffic
    const after = question.slice(m.index! + m[0].length);
    if (/^[\s-]*(?:as\s+)?(?:cheaper|faster|slower|bigger|larger|smaller|dearer|less|better|the\s+(?:cost|price|bill|budget|size|storage|money|capacity)|(?:more|extra)\s+(?!(?:traffic|load|requests?|users?|demand|visitors?|orders?|bookings?)\b)|(?:storage|budget|cost|replicas?|copies|machines?|instances?|servers?|memory|disk|cpus?)\b)/i.test(after)) continue;
    const k = Number(m[1]);
    if (Number.isFinite(k) && k > 1 && k <= 1000 && (about.test(question) || /^\W*$/.test(after) || /\bat\s*$/i.test(question.slice(0, m.index)))) return k;
  }
  // in words, when the question is about traffic: "what if traffic doubles?", "a five times surge"
  if (all.length || !/\b(?:traffic|load|requests?|rps|users?|demand|surge|spike|peak|burst|volume|grow|grows|growth|demand|scale)\b/i.test(question) && !/\b(?:times|-?fold)\s+(?:the\s+|as\s+many\s+|our\s+|today['’]?s?\s+|more\s+){0,2}(?:orders?|bookings?|visitors?|sales?|customers?)\b/i.test(question)) return null;
  const w = multipleInWords(question);
  return w !== null && w > 1 && w <= 1000 ? w : null;
}

/** words for one copy on top of today's: "a second load balancer", "another API server" */
const ONE_MORE = /\b(?:a\s+second|another|an\s+(?:extra|additional)|one\s+more|a\s+(?:spare|further))\s+(?!(?:region|zone|cache|queue|month|year|way|option|kind|type|vendor|cloud|account)\b)[a-z][\w-]*/i;

/** "one bigger database or more API servers": a size for one part against a number of another */
export const BIGGER_OR_MORE = /\b(?:bigger|larger|beefier|upgrad\w+)\b[^?.!]{0,60}\b(?:or|vs\.?|versus|against|than)\b[^?.!]{0,40}\b(?:more|extra|additional|several|another)\b|\b(?:more|extra|additional|several|another)\b[^?.!]{0,60}\b(?:or|vs\.?|versus|against|than)\b[^?.!]{0,40}\b(?:bigger|larger|beefier|upgrad\w+)\b/;

/** A tier by its short name: "sql.large", "compute.medium". */
export const ASKED_TIER = /(?<![\w.])([a-z]+\.(?:nano|micro|small|medium|x?large|\d*xlarge))\b/;

const COUNTS: Record<string, number> = Object.fromEntries("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ").map((w, i) => [w, i + 1]));
/** "What if we cut the API to four replicas?", "add two more machines": how many copies a question names, and whether they
 *  come on top of today's. */
export function askedCopies(question: string): { n: number; more: boolean } | null {
  const m = new RegExp(String.raw`(?<![\w.])(\d{1,3}|${Object.keys(COUNTS).join("|")})\s+(?:(more|extra|additional|fewer|less)\s+)?(?:(?!and\b|or\b|times\b|percent\b|bigger\b|larger?\b|biggest\b|smaller\b|faster\b|big\b)[a-z][\w-]*\s+){0,3}?(?:cop(?:y|ies)|replicas?|instances?|machines?|servers?|nodes?|containers?|tasks?|workers?)\b`, "i").exec(question);
  if (!m) return ONE_MORE.test(question) ? { n: 1, more: true } : null;
  const n = COUNTS[m[1].toLowerCase()] ?? Number(m[1]), less = /fewer|less/i.test(m[2] ?? "") || /\b(?:remov|drop|los|tak)\w*\s+(?:away\s+|out\s+)?$/i.test(question.slice(0, m.index));
  return n > 0 ? { n: less ? -n : n, more: !!m[2] || less || /\badd(?:ing)?\s+$/i.test(question.slice(0, m.index)) } : null;
}
/** "What happens if the cache hit ratio falls to 40%?": the ratio, from 0 to 1. */
export function askedHitRatio(question: string): number | null {
  const m = /\bhit[\s-]*(?:ratio|rate)?\b[^.?!\d]{0,40}(\d{1,3}(?:\.\d+)?)\s*(?:%|percent)/i.exec(question) ?? /(\d{1,3}(?:\.\d+)?)\s*(?:%|percent)\s+(?:cache\s+)?hit/i.exec(question);
  const v = m ? Number(m[1]) / 100 : NaN;
  return v >= 0 && v <= 1 ? v : null;
}

/** Questions the design's own status answers: "Is this OK?", "Where is the bottleneck?", "What does it cost?". */
export const STATUS_QUESTION = /\b(?:do(?:ing)?\s+nothing|leave\s+(?:it|things|everything)|ok(?:ay)?|good|fine|healthy|ready|bottlenecks?|busiest|weak(?:est)?|limit(?:s|ing)?|pass(?:es)?|fail(?:s|ing)?|status|verdict|slow(?:est)?|latency|how much\b[^?]*\b(?:costs?|pay|spend(?:ing)?|month)|(?:what|which)\b.*\bcosts?)\b/;

/** What a question can ask a part to become. */
export const SWAP_WORDS = SPOKEN_NAMES.map((w) => ({ type: w.type, re: new RegExp(w.words), verb: w.needsVerb }));

export const SWAP_VERB = /\b(?:swap\w*|mov(?:e|es|ing)|switch\w*|replac\w*|migrat\w*|chang(?:e|es|ing)|convert\w*|us(?:e|ing)|instead|better)\b/;

/** "Do we need the cache at all?", "Is the broker worth keeping?": whether a part could go. */
export const NEED_QUESTION = /\b(?:do|does)\s+(?:we|i|it|this(?:\s+design)?|you)\s+(?:really\s+|still\s+|even\s+|actually\s+)?need\s+(?:the|this|that|our|a|an|both)\b(?!\s+(?:bigger|larger|second|third|smaller|faster|better|new|another|more|different)\b)(?![^?.!]*\b(?:instead|rather\s+than|or|to\s+(?:scale|resize|grow|upgrade|change|replace))\b)|\b(?:is|are)\s+(?:the|this|that|our)\b[^?.!]{0,40}\b(?:necessary|needed|required|redundant|overkill|worth\s+(?:it|keeping|having|the\s+money|its\s+(?:cost|price|money)))\b|\b(?:can|could|would|should)\s+(?:we|i|it|this)\b[^?.!]{0,25}\b(?:do|live|go|run|cope|manage|work|get\s+by)\s+without\b|\bwhat\s+(?:if|would\s+happen\s+if)\s+(?:there\s+(?:is|was|were)\s+no|we\s+had\s+no)\b/;

/** "What does one booking cost?": a price for one of something, which the engine does not work out. */
export const UNIT_PRICE_QUESTION = /\b(?:cost|price)s?\s+(?:per|of\s+(?:one|a\s+single|each|every))\s+(?!month|part|copy|replica|machine|option)[a-z]+\b|\b(?:does|do|will|would)\s+(?:one|a\s+single|each|every)\s+(?!part|copy|replica|machine|option|month)[a-z]+\s+cost\b|\bhow\s+much\s+(?:does|is|do)\s+(?:one|a\s+single|each|every)\s+(?!part|copy|replica|machine|option|month)[a-z]+\b/;

/** "Is $322 a fair price?" */
export const FAIR_QUESTION = /\b(?:is|are|was|does|do)\b[^?.!]{0,60}\b(?:fair|reasonable|normal|typical|too\s+(?:much|high|expensive)|over-?pay\w*|good\s+(?:price|deal|value)|sound\s+right)\b/;

/** The parts a question names by id or label. */
export function namedNodes(nodes: Architecture["nodes"], q: string): Architecture["nodes"] {
  return nodes.filter((n) => [n.id, n.label ?? ""].some((s) => s.length > 1 && new RegExp(`(?<![\\w-])${s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(q)));
}

/** The kinds a question names that neither the Advisor nor the Architect adds by itself. */
export const kindsNamed = (question: string) => OTHER_PART_WORDS.filter(([, re]) => re.test(question)).flatMap(([id]) => getType(id) ?? []);

export const LOSS_QUESTION = /\b(?:los(?:e|es|ing)|loss of)\s+(?:an?|one|any|the|its)\b|\b(?:crash\w*|outages?|single points?|resilien\w*|redundan\w*|highly? availab\w*|goes? down|fails? over|failover|dies|die)\b|\bone\s+(?:of\s+)?(?:[\w'’]+\s+){0,4}(?:fails|crash\w*)\b|\bwhat\s+(?:if|happens\s+(?:if|when))\s+(?:[\w'’]+\s+){1,4}(?:fails?|crash\w*|stops)\s*\?|\brisky?\b/;

export const SLOW_QUESTION = /\b(?:why|what|where|which)\b.*\b(?:slow(?:est|er)?|latency|response times?|worst path|longest)\b/;

/** "Why does the database cost so much?", "What drives the bill?" */
export const COST_QUESTION = /\bwhy\b.*\b(?:costs?|expensive|dear|pricey|bill|price)\b|\bwhat\b.*\b(?:drives?|makes? up|is behind)\b.*\b(?:costs?|bill|spend|price)\b|\bwhere\b.*\b(?:money|spend|budget|cost)\b.*\bgo(?:es|ing)?\b/;

export const FIRST_QUESTION = /\b(?:breaks?|gives? way|fails?|runs? out|saturates?|overload(?:s|ed)?|bottlenecks?|limits?|fills? up|collapses?|chokes?)\b.{0,30}\bfirst\b|\bfirst\b.{0,30}\b(?:break|give way|fail|run out|saturate|overload|fill|collapse|bottleneck|limit)|\bwhat (?:breaks|gives way|fails|will break|would break)\b/;

/** The traffic a question asks about, as a multiple of normal traffic, held against the peak the design has today. */
export interface AskedSurge { level: number;
  /** growth ("traffic doubles") was asked about, so the level is a multiple of today's peak */
  ofPeak: boolean;
  /** the rate or the surge named is within today's peak: there is nothing more to carry */
  within: boolean;
  /** the question speaks of traffic that stays ("permanently", "next year"): the normal rate it asks about, in requests a
   *  second, with the design's own peak on top. The level is then today's. */
  steady?: number;
  /** how long each peak lasts and how often it comes, when the question says */
  lasts?: { minutes?: number; perMonth?: number } }

/** The steps that put the traffic a question asks about on a design. */
export function surgeSteps(level: number, lasts?: AskedSurge["lasts"]): ScenarioStep[] {
  return [{ kind: "surge", level }, ...(lasts?.minutes ? [{ kind: "mutation" as const, id: `set_workload:peakDurationMin:${lasts.minutes}` }] : []), ...(lasts?.perMonth ? [{ kind: "mutation" as const, id: `set_workload:peaksPerMonth:${lasts.perMonth}` }] : [])];
}

const WEEKDAY = /\b(?:every|each|on)\s+(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b/i;
/** "for two hours every Friday": how long a surge lasts, and how many come in a month. */
function askedLength(question: string): AskedSurge["lasts"] {
  const long = /\b(?:for|lasts?|lasting|of)\s+(?:about\s+|around\s+|up\s+to\s+)?((?:\d+(?:\.\d+)?|[a-z]+|half\s+an)\s*-?\s*(?:minutes?|mins?|hours?|hrs?))\b/i.exec(question) ?? /\b((?:\d+(?:\.\d+)?|[a-z]+)[\s-](?:minutes?|hours?))(?:[\s-]long)?\s+(?:surge|spike|peak|burst)/i.exec(question);
  const n = long ? (/^half/i.test(long[1]) ? 0.5 : /^an?\b/i.test(long[1]) ? 1 : readNumber(long[1])) : null;
  const minutes = n ? Math.round(n * (/h(?:ou)?rs?$/i.test(long![1]) ? 60 : 1)) : undefined;
  const { stated } = checkStated(question, parseRequirement(question).filter((x) => x.field === "peaksPerMonth"));
  const perMonth = stated[0]?.value ?? (WEEKDAY.test(question) || /\b(?:every|each|per|a)\s+week\b/i.test(question) ? 4 : /\b(?:every|each|per|a)\s+day\b|\bdaily\b/i.test(question) ? 30 : /\b(?:every|each|per|a)\s+month\b|\bmonthly\b/i.test(question) && minutes ? 1 : undefined);
  const out = { ...(minutes && minutes <= 43_800 ? { minutes } : {}), ...(perMonth && minutes ? { perMonth } : {}) };
  return out.minutes ? out : undefined;
}

/** "How do I make it pass?" */
export const PASS_QUESTION = /\b(?:make|get|have|bring)\b[^?.!]{0,40}\b(?:pass(?:es|ing)?|feasible|work(?:ing)?|valid)\b|\b(?:need|have|must|should)\b[^?.!]{0,30}\bto\s+pass\b|\bhow\b[^?.!]{0,30}\b(?:fix|repair|solve)\b|\bfix\s+(?:it|this|the\s+design)\b/;

/** "One large server or many small ones?": size against number, whatever the parts are called. */
const BIG = String.raw`(?:bigger|biggest|larger?|largest|big|huge|beefy|powerful|x?x?large|\d*xl(?:arge)?)`, SMALL = String.raw`(?:small(?:er)?|little|tiny|medium|modest)`;
export const SHAPE_QUESTION = new RegExp(String.raw`\b(?:one|a|single)\s+(?:single\s+|very\s+|really\s+)?${BIG}\b[^?.!]{0,60}\b(?:many|several|multiple|more|a\s+few|lots\s+of|two|three|four|five|six|eight|ten|\d+)\s+(?:of\s+)?${SMALL}\b|\b(?:many|several|multiple|more|a\s+few|lots\s+of|two|three|four|five|six|eight|ten|\d+)\s+${SMALL}\b[^?.!]{0,60}\b(?:one|a|single)\s+(?:single\s+|very\s+)?${BIG}\b`);

/** Traffic that is there to stay, not a peak that passes. */
const LASTING = /\b(?:permanent(?:ly)?|for\s+good|from\s+now\s+on|all\s+(?:day|month|year|the\s+time)|around\s+the\s+clock|every\s+day|steady|steadily|sustained|constant(?:ly)?|continuous(?:ly)?|normal(?:ly)?|average|baseline|every\s+(?:month|year)|(?:next|this|per|each|by\s+the\s+end\s+of\s+the)\s+(?:year|quarter)|(?:over|within|in)\s+(?:the\s+)?(?:next|coming|a|two|three|\d+)\s*(?:years?|quarters?|months?)|year\s+(?:on|over)\s+year|long[\s-]term)\b/i;
const PASSING = /\b(?:surges?|spikes?|bursts?|peaks?|sales?\s+day|black\s+friday|for\s+(?:an?|one|two|\d+)\s+(?:minutes?|hours?)|times\s+(?:the\s+)?(?:normal|usual|average|everyday)|(?:\d\s*[x×]|times|twice|doubl\w+|tripl\w+|quadrupl\w+|above|over|than|from)\s+(?:the\s+|our\s+|your\s+|its\s+|my\s+)?(?:normal|usual|average|everyday)\s+(?:traffic|load|rate|level))\b/i;
/** Words that leave no doubt, whatever the rise is measured from. */
const FOR_GOOD = /\b(?:permanent(?:ly)?|for\s+good|from\s+now\s+on)\b/i;

const ABOUT_TRAFFIC = /\b(?:traffic|load|requests?|users?|demand|volume|visitors?|orders?|bookings?|usage)\b/i;
const RATE = /(?<![\w.,$])(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:rps|qps|req(?:uest)?s?\s*(?:\/|per|an?|each|every)\s*(?:seconds?|sec|s)\b)/i;
export const RATE_QUESTION = RATE;
const PERCENT_UP = /(\d+(?:\.\d+)?)\s*(?:%|percent)\s+(?:more|extra|higher|increase|growth|rise|jump|up)\b|\b(?:up|grow(?:s|th)?|rises?|increas(?:es?|ed)|climbs?|jumps?|higher)\s+(?:by\s+|of\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)/i;

const GROWTH = /\b(?:doubl|tripl|quadrupl)(?:e|es|ed|ing)\b|\b(?:grow(?:s|n|th|ing)?|increas(?:e|es|ed|ing)|rises?|climbs?|goes\s+up)\b|\btimes\s+(?:the|our|as\s+much|today|current|more)\b/i;

export function askedSurge(question: string, base?: Architecture): AskedSurge | null {
  const read = readSurge(question, base);
  const lasts = read && !read.steady && read.level > 1 ? askedLength(question) : undefined;
  return read && lasts ? { ...read, lasts } : read;
}
function readSurge(question: string, base?: Architecture): AskedSurge | null {
  const peak = base?.workload.peakMultiplier ?? 1, normal = base?.workload.rps ?? 0;
  // up to the next hundredth, so that a rate is covered in full
  const lasting = FOR_GOOD.test(question) || (LASTING.test(question) && !PASSING.test(question));
  const stays = (rps: number): AskedSurge => ({ level: peak, ofPeak: false, within: false, steady: Math.ceil(rps * 100 - 1e-9) / 100 });
  const to = (level: number, ofPeak = false): AskedSurge => ({ level: Math.min(MAX_PEAK_MULTIPLIER, Math.ceil(level * 100 - 1e-9) / 100), ofPeak, within: false });
  const rate = RATE.exec(question);
  if (rate && normal > 0) {
    const n = Number(rate[1].replace(/,/g, "")) * (rate[2] ? 1000 : 1);
    if (Number.isFinite(n) && n > 0 && lasting) return stays(n);
    if (Number.isFinite(n) && n > 0) return n <= normal * peak ? { level: peak, ofPeak: false, within: true } : to(n / normal);
  }
  const up = ABOUT_TRAFFIC.test(question) ? PERCENT_UP.exec(question) : null;
  if (up && !/\b(?:cost|bill|price|budget|spend|cheaper|dearer)\b[^?.]{0,25}$/i.test(question.slice(0, up.index))) return lasting && normal > 0 ? stays(normal * (1 + Number(up[1] ?? up[2]) / 100)) : to(peak * (1 + Number(up[1] ?? up[2]) / 100), peak > 1);
  const k = askedLevel(question);
  if (k === null) return null;
  if (lasting && normal > 0) return stays(normal * k);
  // "traffic doubles" is growth of everything, the peak included; "a 3× surge" is three times normal traffic, as on screen
  if (GROWTH.test(question) && !/\b(?:surges?|spikes?|bursts?)\b/i.test(question)) return to(k * peak, peak > 1);
  return k > peak ? to(k) : { level: peak, ofPeak: false, within: true };
}

export { needsConsistency } from "@systemcraft/engine";

/** "How much more traffic can this take before it breaks?" */
export const HEADROOM_QUESTION = /\bhow\s+(?:much|many|far|high)\b[^?]*\b(?:traffic|load|users?|requests?|growth|grow|rps|orders?|visitors?)\b[^?]*\b(?:take|handle|cope|carry|serve|support|sustain|absorb|grow|scale|before|breaks?|hold)\b|\bhow\s+(?:far|high|much\s+further)\s+can\b[^?]*\b(?:grow|go|scale|stretch)\b|\b(?:max(?:imum)?|highest|most)\s+(?:traffic|load|rps|requests?)\b|\bheadroom\b/;

/** What a question may ask about that the engine cannot price, by the name to use for it. */
/** A database that scales by itself: not the serverless function, which its name sounds like. */
export const SERVERLESS_STORE = /\baurora(?:\s+serverless)?(?:\s+v\d)?\b|\bserverless\s+(?:databases?|dbs?|postgres\w*|mysql|sql|rds|stores?)\b/gi;
const NOT_PRICED: [RegExp, string][] = [
  [new RegExp(SERVERLESS_STORE.source, "i"), "a database that scales by itself (Aurora Serverless)"],
  [/\bshard(?:s|ed|ing)?\b/i, "sharding"], [/\b(?:arm|graviton)\b/i, "another kind of processor (ARM)"], [/\bspot\s+(?:instances?|machines?|capacity|pricing)\b|\bpreemptible\b/i, "Spot instances"],
  [/\b(?:reserved\s+(?:instances?|capacity)|savings\s+plans?|commit(?:ment|ting)\s+(?:discounts?|for)|(?:one|three)[\s-]year\s+(?:term|commit\w*|deal))\b/i, "a commitment discount (set one on a component in its settings, and the total follows)"],
  [/\b(?:multi[\s-]?region|(?:second|another|two|several|multiple)\s+regions?|active[\s-]active)\b/i, "running in several regions"], [/\b(?:gets?|becomes?|runs?|goes|is|were|was|turns?)\s+(?:about\s+)?(?:\d+(?:\.\d+)?\s*(?:%|percent|x|×|times)\s+|twice\s+(?:as\s+)?|much\s+|a\s+lot\s+)?slower\b(?!\s+than)/i, "a component that runs slower than its rated speed"], [/\b(?:kubernetes|eks|k8s)\b/i, "Kubernetes"], [/\b(?:index(?:es|ing)?|partition(?:s|ed|ing)?|query\s+tuning|connection\s+pool\w*)\b/i, "tuning inside a database"],
];
export const notPriced = (question: string): string[] => NOT_PRICED.filter(([re]) => re.test(question)).map(([, name]) => name);

/** "… without losing resilience", "… and still survive losing a machine": a condition on every option, not a question. */
const RESILIENT = /[,;]?\s*\b(?:without\s+(?:losing|giving\s+up|hurting|sacrificing|reducing|weakening|compromising)|while\s+(?:keeping|staying|remaining)|and\s+(?:still\s+)?(?:stay(?:ing)?|keep(?:ing)?|remain(?:ing)?|surviv(?:e|ing))|but\s+(?:stay|keep|remain|still\s+survive)|(?:still|to)\s+be\s+able\s+to\s+survive|(?:way|cost)\s+to\s+(?:survive|tolerate|withstand)|(?:so\s+)?that\s+(?:it\s+)?survives?)\b[^?.!]{0,40}?\b(?:resilien\w*|redundan\w*|availab\w*|fault[\s-]toleran\w*|(?:los(?:s|e|ing)|failure)\s+(?:of\s+)?(?:an?|one|any)\s+(?:\w+\s+)?\w+|los(?:e|ing)\s+(?:an?|one|any)\s+\w+)/i;
export function needsResilience(question: string): { needed: boolean; rest: string } {
  const m = RESILIENT.exec(question);
  return m ? { needed: true, rest: question.replace(m[0], " ") } : { needed: false, rest: question };
}

/** "Replace Kafka with SQS", "use SQS instead of Kafka": the kind that goes and the kind that comes, when both are named. */
export function swapPair(q: string, nodes: Architecture["nodes"] = []): { from: string; to: string; replaces: boolean } | null {
  const kind = (text: string, last = false): string | null => {
    const at = [...SWAP_WORDS, ...PLAIN_NAMES].map((w) => ({ type: w.type, at: text.search(w.re) })).filter((x) => x.at >= 0).sort((a, b) => a.at - b.at);
    // "than the Message store": a part of the design by its own name
    return (last ? at.at(-1) : at[0])?.type ?? getType(namedNodes(nodes, text)[0]?.type ?? "")?.id ?? null;
  };
  const verb = /\b(?:replac\w*|swap\w*|migrat\w*|mov(?:e|ing)|switch\w*|chang\w*|convert\w*)\b(?!\s+in\b)([^?.!]{0,60}?)\b(?:with|for|by|to|into|onto)\b([^?.!]{0,60})/.exec(q);
  const pair = verb ? { from: kind(verb[1]), to: kind(verb[2]), replaces: true } : null;
  if (pair?.from && pair.to && pair.from !== pair.to) return pair as { from: string; to: string; replaces: boolean };
  const other = /([^?.!]{0,60})\b(?:instead\s+of|rather\s+than)\b([^?.!]{0,60})/.exec(q), a = other && kind(other[1], true), b = other && kind(other[2]);
  if (a && b && a !== b) return { from: b, to: a, replaces: false };
  // "is Postgres cheaper than DynamoDB for this?": the one that the design has against the other
  // "an API gateway versus the load balancer": the one that the design has against the other
  const versus = /([^?.!]{0,60})\b(?:vs\.?|versus|compared\s+(?:with|to)|as\s+opposed\s+to|or)\s+([^?.!]{0,60})/.exec(q), x = versus && kind(versus[1], true), y = versus && kind(versus[2]), own = (type: string) => nodes.some((n) => getType(n.type)?.id === type);
  if (x && y && x !== y && own(x) !== own(y) && getType(own(x) ? x : y)?.swapTargets.includes(own(x) ? y : x)) return own(x) ? { from: x, to: y, replaces: false } : { from: y, to: x, replaces: false };
  const than = /([^?.!]{0,60})\b(?:cheaper|less\s+expensive|dearer|more\s+expensive|better|faster|quicker|slower|safer|(?:costs?|save)\s+(?:me\s+|us\s+)?(?:less|more)|a\s+better\s+(?:fit|choice))\b[^?.!]{0,20}?\bthan\b([^?.!]{0,60})/.exec(q), c = than && kind(than[1], true), d = than && kind(than[2]);
  if (!c || !d || c === d) return null;
  const has = (type: string) => nodes.some((n) => getType(n.type)?.id === type);
  return has(c) && !has(d) ? { from: c, to: d, replaces: false } : { from: d, to: c, replaces: false };
}

/** A budget or a response-time limit that a question sets ("under $300", "reach 40 ms at p95"), and whether it names an
 *  amount of money or time that is not one. */
export function askedLimits(question: string): { budget?: number; maxLatencyMs?: number; latencyStat?: "mean" | "p95" | "p99"; unused: boolean } {
  const { stated } = checkStated(question, parseRequirement(question).filter((x) => x.field === "budget" || x.field === "maxLatencyMs"));
  const out: ReturnType<typeof askedLimits> = { unused: false };
  let accepted = 0;
  for (const s of stated) {
    const at = question.indexOf(s.quote), before = question.slice(0, at), after = question.slice(at + s.quote.length);
    const limits = (accepted && /^\s*(?:(?:a|per)\s+month\s+)?(?:and|,|with)\s+(?:under\s+|a\s+)?$/i.test(question.slice(accepted, at))) || /\b(?:under|below|within|at\s+most|less\s+than|max\w*|half\s+a\s+second|sub-?second)\b/i.test(s.quote)
      || /\b(?:under|below|within|most|than|max\w*|up\s+to|budgets?|limit\w*|cap\w*|only|reach|hit|achieve|target\w*|stay\w*|keep\w*|get\w*|meet\w*|have|spend|for|to|is|of|at)\b[^.?!$\d]{0,20}$/i.test(before)
      || /^\s*(?:(?:a|per)\s+month\s+|monthly\s+)?(?:budget|limit|cap|target|latency|response|max|or\s+(?:less|under|faster|below)|ceiling)\b/i.test(after);
    // "saves $300", "$300 more", "why does it cost $300": an amount that is not a limit
    const other = FAIR_QUESTION.test(question.toLowerCase()) || /\b(?:sav\w*|by|extra|another|adds?|costs?|costing|paying|pays?|from)\s+(?:me\s+|us\s+|about\s+|around\s+)?$/i.test(before) || /^\s*(?:more|less|extra|cheaper|dearer|slower|faster)\b/i.test(after);
    if (!limits || other) { out.unused = true; continue; }
    accepted = at + s.quote.length; // "$700 a month and 120 ms": the second amount is a limit as the first one is
    if (s.field === "budget") out.budget = s.value;
    else { out.maxLatencyMs = s.value; const p = /\bp\s?(95|99)\b|\b(95|99)(?:th)?[\s-]+percentile\b/i.exec(question); if (p) out.latencyStat = `p${p[1] ?? p[2]}` as "p95" | "p99"; }
  }
  const left = stated.reduce((t, s) => t.replace(s.quote, " "), question);
  if (/[$€£]\s*\d|\d\s*(?:ms|milliseconds?|seconds?|dollars?|euros?|usd)\b/i.test(left)) out.unused = true;
  return out;
}
