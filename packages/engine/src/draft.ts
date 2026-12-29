// AI draft support: stated values are read by code from the requirement's own words, never from the LLM.
// The same reader checks the LLM's quotes and backs the offline fallback (parser + two fixed templates).
import type { Architecture, ArchNode, ArchEdge, ValidationIssue, Workload, Constraints } from "@systemcraft/shared";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK, getType, WORKLOAD_DEFAULTS } from "@systemcraft/knowledge";
import { size } from "./sizer";
import { runEngine } from "./engine";
import { designsTried, runArchitect } from "./architect";
import { namedParts, needsConsistency, refusedParts } from "./wording";
import type { EngineResult } from "@systemcraft/shared";

export type DraftField = "rps" | "readPct" | "payloadKb" | "peakMultiplier" | "budget" | "maxLatencyMs" | "peakDurationMin" | "completionWindowMin" | "cacheHitPct" | "peaksPerMonth";

export interface StatedValue { field: DraftField; quote: string; value: number }
export interface DraftForm {
  /** the figure the latency limit applies to, when the requirement names a percentile */
  latencyStat?: "p95" | "p99";
  stated: StatedValue[];
  /** fields that took their fixed default, marked "assumed" */
  assumed: { field: DraftField; value: number | null }[];
  diagnostics: ValidationIssue[];
}

const MINUTES_OR_HOURS = /(?<![a-z])(?:min(?:ute)?s?|h(?:ou)?rs?)\b/i;
const UNIT_WORDS: Record<DraftField, RegExp> = {
  // a unit may touch its number ("700rps", "120ms", "4KB"): only a letter before it makes it part of another word
  rps: /(?<![a-z])(rps|qps|(?:req(?:uest)?s?|events?|messages?|orders?|bookings?|transactions?|calls?|(?:page\s*)?views?|hits?|jobs?|uploads?|writes?|reads?|readings?|records?|updates?|pings?|payments?|quer(?:y|ies)|searches|clicks?|logins?|check-?ins?|tickets?|images?|photos?|files?|documents?|emails?|notifications?|measurements?|samples?|positions?|trips?|visits?)\s*(per|\/|a|an|each|every)\s*(second|sec|s|minute|min|hour|day|week|month)|(daily|hourly|weekly|monthly)\s+requests?|requests?\s+(daily|hourly|weekly|monthly)|users?\s*per\s*second)\b/i,
  readPct: /\b(?:read|write)s?[\s-]only\b|\b(?:no|zero|without(?:\s+any)?)\s+(?:reads?|writes?)\b|\breads?\s+and\s+writes?\b|\b(?:all|only|purely)\s+(?:reads?|writes?)\b|(%|percent).*\b(reads?|read-heavy|writes?)\b|\b(reads?|writes?)\b.*(%|percent)/i,
  payloadKb: /(?<![a-z])kb\b|kilobytes?/i,
  peakMultiplier: /[x×]|times|\w-?fold\b|doubl|tripl|quadrupl|twice/i,
  budget: /\$|usd|dollars?|\/\s*mo|(?:per|a|an|each|every)\s*(?:month|year|annum|week|day)|monthly|yearly|annual/i,
  maxLatencyMs: /(?<![a-z])ms\b|milliseconds?|[\da-z]\s*(?<![a-z])(s|secs?|seconds?)\b|sub-?second/i,
  peakDurationMin: MINUTES_OR_HOURS,
  completionWindowMin: MINUTES_OR_HOURS,
  peaksPerMonth: /\b(?:month|week|day|weekend)s?\b|day\b/i,
  cacheHitPct: /(?=.*(?:%|percent))(?:.*\bcache|.*\bhit\b)/i,
};

const WEEKDAYS = /\b(?:mon|tues|wednes|thurs|fri|satur|sun)days?\b|\bweekends?\b/i;
const RANGES: Record<DraftField, [number, number]> = {
  rps: [0, 10_000_000], readPct: [0, 100], payloadKb: [0, 100_000], peakMultiplier: [1, 100], budget: [0, 100_000_000],
  maxLatencyMs: [1, 600_000], peakDurationMin: [1, 1440], completionWindowMin: [1, 100_000], cacheHitPct: [0, 100], peaksPerMonth: [1, 1000],
};

const NUMBER = /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*(k|m|thousand|million|billion)(?![a-z]))?/gi;

// Numbers in words ("twelve hundred", "two thousand", "seventy-five"), and "double" or "triple" for a peak.
const ONES: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000 };
const ONE_WORD = `(?:${[...Object.keys(ONES)].sort((a, b) => b.length - a.length).join("|")}|hundred|thousand|million)`;
const IN_WORDS = String.raw`(?:(?:half\s+an?\s+(?:hundred|thousand|million)|${ONE_WORD})(?:[\s-]+(?:and\s+a\s+half|(?:and\s+)?${ONE_WORD}))*)`;
const MULTIPLE = String.raw`(?:doubl|tripl|quadrupl)(?:e|es|ed|ing)|twice(?!\s+(?:a|per|each|every)\s+(?:day|week|month))`;

function wordsToNumber(text: string): number {
  let total = 0, part = 0;
  for (const w of text.toLowerCase().split(/[\s-]+/)) {
    if (w in ONES) part += ONES[w];
    else if (w === "half") part += 0.5;
    else if (w === "hundred") part = (part || 1) * 100;
    else if (w in SCALES) { total += (part || 1) * SCALES[w]; part = 0; }
  }
  return total + part;
}

/** Read exactly one number from a quote: digits with thousands separators, a decimal point and an optional k or m, or
 *  the same number in words. */
export function readNumber(quote: string): number | null {
  const all = [...quote.matchAll(NUMBER)];
  if (all.length === 0) {
    const inWords = [...quote.matchAll(new RegExp(String.raw`\b${IN_WORDS}(?=\b|fold)`, "gi"))];
    if (inWords.length === 1) return wordsToNumber(inWords[0][0]);
    const m = inWords.length ? null : new RegExp(String.raw`\b(?:${MULTIPLE})\b`, "i").exec(quote);
    return m ? (/^d|^tw/i.test(m[0]) ? 2 : /^t/i.test(m[0]) ? 3 : 4) : null;
  }
  if (all.length !== 1) return null;
  const [, int, frac, suf] = all[0];
  let v = Number(int.replace(/,/g, "") + (frac ? "." + frac : ""));
  v *= { k: 1000, thousand: 1000, m: 1_000_000, million: 1_000_000, billion: 1_000_000_000 }[suf?.toLowerCase() ?? ""] ?? 1;
  return Number.isFinite(v) ? v : null;
}

/** How many months the period of a budget lasts, from the words of its quote and the ones right beside it. */
function budgetPeriod(requirement: string, quote: string): { months: number; name: string } | null {
  const at = requirement.indexOf(quote), before = requirement.slice(Math.max(0, at - 40), at), after = requirement.slice(at + quote.length);
  const near = `${quote}${/^\s*(?:usd|dollars?)?\s*(?:\/|per|a|an|each|every|yearly|annually|weekly|daily|hourly|quarterly)\s*[a-z]*/i.exec(after)?.[0] ?? ""}`;
  const lead = /\b(annual|yearly|quarterly|weekly|daily|hourly)\b[^.;,\d]*$/i.exec(before)?.[1] ?? "";
  const periods: [RegExp, number, string][] = [
    [/\b(?:year|annum|yearly|annual|annually|yr)\b/i, 12, "year"], [/\b(?:quarter|quarterly)\b/i, 3, "quarter"], [/\b(?:week|weekly|wk)\b/i, 12 / 52, "week"],
    [/\b(?:day|daily)\b/i, 24 / 730, "day"], [/\b(?:hour|hourly|hr)\b/i, 1 / 730, "hour"],
  ];
  if (/\b(?:month|monthly|mo)\b/i.test(near)) return null;
  const p = periods.find(([re]) => re.test(near)) ?? periods.find(([re]) => re.test(lead));
  return p ? { months: p[1], name: p[2] } : null;
}

/** "1,000 rps at peak", "peaks of 1,000 requests per second": a rate, not a multiple. */
const RATE = String.raw`(?:rps|qps|(?:req(?:uest)?|event|message|order|booking|transaction|call|write|read)?s?\s*(?:per|\/|a|each|every)\s*(?:second|sec|s))\b`;
const BUSY_TIME = String.raw`(?:peaks?|busy|rush|lunch\w*|dinner\w*|evenings?|mornings?|nights?|noon|midday|weekends?|holidays?|sales?\b(?!\s+(?:team|staff))|black\s+friday|cyber\s+monday|launch\w*|match\s+days?)`;
const PEAK_RATE = new RegExp(String.raw`${RATE}\s+(?:at|in|during|over|on|around)\s+(?:the\s+|its\s+|a\s+)?${BUSY_TIME}|\b(?:peak(?:s|ing)?|spik(?:es?|ing)|surg(?:es?|ing)|burst(?:s|ing)?)\b[^.;\d]{0,20}[\d.,]+\s*k?\s*${RATE}`, "i");

/** "40,000 sensors, each sending a reading every 20 seconds": so many senders over the seconds between two messages. */
const SENDERS = String.raw`(?:sensors?|devices?|clients?|machines?|meters?|vehicles?|trucks?|cars?|phones?|terminals?|users?|agents?|stations?|cameras?|players?)`;
/** "40,000 scooters, each sending …": whatever they are called, each of them sends */
const SENDS = String.raw`(?:[a-z-]+\s+){0,2}[a-z-]+s?\s*,?\s+(?:each|every\s+one|all)\s+(?:of\s+them\s+|of\s+which\s+)?(?:send|report|post|publish|emit|upload|transmit|push|ping|writ)(?:s|es|ing|ting)?`;
const EACH_EVERY = new RegExp(String.raw`((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:k|m|thousand|million)(?![a-z]))?)\s+(?:(?:[a-z]+\s+){0,2}${SENDERS}|${SENDS})\b(?:[^.;\d]|\d+(?:\.\d+)?\s*(?:kb|bytes?|mb)\b){0,60}?\bevery\s+(?:(\d+(?:\.\d+)?|${ONE_WORD})\s+)?(seconds?|secs?|minutes?|mins?|hours?)\b`, "i");
/** "20,000 daily active users, each making 30 requests a day": so many people times what each of them does. */
const PEOPLE = String.raw`(?:users?|customers?|visitors?|clients?|members?|people|players?|drivers?|riders?|shoppers?|students?|patients?|subscribers?|sensors?|devices?|cameras?|vehicles?|agents?|stores?|shops?|sellers?)`;
const COUNT = String.raw`((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:k|m|thousand|million)(?![a-z]))?)`;
const EACH_MAKES = new RegExp(String.raw`${COUNT}\s+(?:[a-z]+\s+){0,3}${PEOPLE}\b(?=[^.;]{0,90}\b(?:each|every|apiece|per\s+${PEOPLE}|on\s+average|who|that)\b)[^.;\d]{0,60}?${COUNT}\s+(?:[a-z]+\s+){0,2}?(?:(?:each|apiece|per\s+${PEOPLE})\s+)?(?:per|a|an|each|every|\/)\s*(second|minute|hour|day|week|month)\b(?:\s+(?:each|apiece))?`, "i");
/** "9 reads for every write": so many of one kind for one of the other. */
const EACH_OTHER = new RegExp(String.raw`(\d+(?:\.\d+)?|\b${IN_WORDS})\s+(read|write)s?\s+(?:for\s+(?:every|each)|per|to\s+(?:every|each|one|a))\s+(?:(?:one|single)\s+)?(?:read|write)\b`, "i");
/** "a read to write ratio of 9:1": the kinds stand before the numbers. */
const RATIO_OF = /\b(read|write)s?\s*(?:[-\s]to[-\s]|\/|:|-)\s*(?:read|write)s?\s+(?:ratio|mix|split)\s*(?:of|is|at|:|=)?\s*\d+\s*(?::|to|\/)\s*\d+/i;
const WRITING = String.raw`(?:uploads?|writes?|orders?|bookings?|updates?|payments?|inserts?|posts?|sign-?ups?)`, READING = String.raw`(?:views?|reads?|searches|downloads?|look-?ups?|hits?|page\s*views?|quer(?:y|ies))`;
const PER_SECOND = String.raw`(?:\s*(?:per|\/|a|each|every)\s*(?:second|sec|s)\b)`;
/** "80 uploads per second and 1,000 views per second": two kinds of request, which add up. */
const TWO_RATES = new RegExp(String.raw`${COUNT}\s+(?:[a-z]+\s+)?(${WRITING}|${READING})${PER_SECOND}?\s*(?:,|and|plus|,\s*and)\s+(?:about\s+)?${COUNT}\s+(?:[a-z]+\s+)?(${WRITING}|${READING})${PER_SECOND}`, "i");
const twoRates = (text: string) => { const m = TWO_RATES.exec(text), w = new RegExp(`^${WRITING}$`, "i"); return m && w.test(m[2]) !== w.test(m[4]) ? { quote: m[0], a: readNumber(m[1])!, b: readNumber(m[3])!, firstWrites: w.test(m[2]) } : null; };
const BARE_RATE = /^[\d.,]+\s*(?:k|thousand|million)?\s*(?:per|\/|a|each|every)\s*(?:second|sec|minute)$/i;
const SECONDS: Record<string, number> = { second: 1, minute: 60, hour: 3600, day: 86_400, week: 604_800, month: 2_628_000 };
/** "mostly writes": a share in words, taken as four in five */
const MOSTLY = /\b(?:mostly|mainly|largely|predominantly)\s+(reads?|writes?)\b|\bwrite[\s-]heavy\b/i;

const EVEN = /\bhalf\s+(?:of\s+)?(?:(?:the|all|our|its)\s+)?(?:(?:requests|traffic|calls|load)\s+(?:is|are)\s+)?(?:reads?|writes?)\b|\bhalf\s+(?:of\s+(?:the\s+)?(?:requests|traffic)\s+(?:are\s+|is\s+)?)?reads?\s*(?:,|and|\/)?\s*(?:the\s+other\s+)?half\s+(?:are\s+)?writes?\b|\bhalf\s+writes?\s*(?:,|and|\/)?\s*half\s+reads?\b|\ban?\s+(?:even|equal)\s+(?:mix|split)\s+of\s+reads?\s+and\s+writes?\b|\breads?\s+and\s+writes?\s+(?:are\s+)?(?:(?:about|roughly|nearly|almost|more\s+or\s+less)\s+)?(?:even(?:ly\s+split)?|equal|the\s+same|half\s+and\s+half|balanced)\b/i;

/** Check stated entries against the requirement: word-for-word quote, one number, a known unit word, in range. */
export function checkStated(requirement: string, entries: { field: string; quote: string }[]): { stated: StatedValue[]; diagnostics: ValidationIssue[] } {
  const stated: StatedValue[] = [];
  const diagnostics: ValidationIssue[] = [];
  for (const e of entries) {
    const field = e.field as DraftField;
    const reject = (why: string) => diagnostics.push({ severity: "warning", code: "STATED_VALUE_REJECTED", message: `"${e.quote}" for ${e.field}: ${why}` });
    if (!(field in RANGES)) { reject("unknown field"); continue; }
    if (!e.quote || !requirement.includes(e.quote)) { reject("the quote is not in the requirement word for word"); continue; }
    let v = readNumber(e.quote);
    const senders = field === "rps" ? EACH_EVERY.exec(e.quote) : null;
    if (senders) {
      const seconds = (senders[2] ? readNumber(senders[2]) ?? 1 : 1) * (/^h/i.test(senders[3]) ? 3600 : /^m/i.test(senders[3]) ? 60 : 1);
      v = Math.ceil(readNumber(senders[1])! / seconds);
      diagnostics.push({ severity: "info", code: "RATE_CONVERTED", message: `"${e.quote}" is about ${v.toLocaleString("en-US")} requests a second, one for each message.` });
    }
    const makes = field === "rps" && !senders ? EACH_MAKES.exec(e.quote) : null;
    if (makes) {
      v = Math.ceil((readNumber(makes[1])! * readNumber(makes[2])!) / SECONDS[makes[3].toLowerCase()]);
      diagnostics.push({ severity: "info", code: "RATE_CONVERTED", message: `"${e.quote}" is an average of about ${v.toLocaleString("en-US")} requests a second. Busy hours run above the average: set the peak if you know it.` });
    }
    const two = field === "rps" || field === "readPct" ? twoRates(e.quote) : null;
    if (two) {
      v = field === "rps" ? two.a + two.b : Math.round((1000 * (two.firstWrites ? two.b : two.a)) / (two.a + two.b)) / 10;
      if (field === "rps") diagnostics.push({ severity: "info", code: "RATE_CONVERTED", message: `"${e.quote}" is ${v.toLocaleString("en-US")} requests a second together.` });
    }
    const other = field === "readPct" && !two ? EACH_OTHER.exec(e.quote) : null;
    if (other) { const n = readNumber(other[1]) ?? 1, share = Math.round((1000 * n) / (n + 1)) / 10; v = /^r/i.test(other[2]) ? share : Math.round((100 - share) * 10) / 10; }
    const mostly = field === "readPct" && v === null ? MOSTLY.exec(e.quote) : null;
    if (mostly) {
      v = /^r/i.test(mostly[1] ?? "") ? 80 : 20;
      diagnostics.push({ severity: "info", code: "SHARE_FROM_WORDS", message: `"${e.quote}" is taken as ${v}% reads. Set the share under Traffic if you know it.` });
    }
    // three amounts that hold no numeral: "write-only", "within a second" and "half a second"
    if (field === "readPct" && v === null) v = /\b(?:reads?[\s-]only|(?:all|only|purely)\s+reads?|(?:no|zero|without(?:\s+any)?)\s+writes?)\b/i.test(e.quote) ? 100 : /\b(?:writes?[\s-]only|(?:all|only|purely)\s+writes?|(?:no|zero|without(?:\s+any)?)\s+reads?)\b/i.test(e.quote) ? 0 : null;
    if (field === "peaksPerMonth") {
      if (v === null) v = /\btwice\b/i.test(e.quote) ? 2 : /\bonce\b|\b(?:every|each|on)\b/i.test(e.quote) ? 1 : null;
      // "every Sunday" comes once a week, and "twelve match days a month" twelve times a month
      if (v !== null) v = Math.round(v * (/\b(?:a|per|each|every)\s+day\b|\bdaily\b/i.test(e.quote) ? 30 : WEEKDAYS.test(e.quote) ? 52 / 12 : /\bweek\b/i.test(e.quote) ? 52 / 12 : 1));
    }
    if (field === "readPct" && v === null && EVEN.test(e.quote)) v = 50;
    if (field === "maxLatencyMs" && v === null) v = /\bhalf\s+a\s+second\b/i.test(e.quote) ? 0.5 : /\bquarter\s+of\s+a\s+second\b/i.test(e.quote) ? 0.25 : /\b(?:a|the)\s+second\b|\bsub-?second\b/i.test(e.quote) ? 1 : null;
    // "9:1 read to write" is a share of nine in ten
    const parts = field === "readPct" && !two && !other ? /(\d+)\s*(?::|to|\/)\s*(\d+)/i.exec(e.quote) : null;
    if (parts && Number(parts[1]) + Number(parts[2]) > 0) v = (100 * Number(parts[/^w/i.test(RATIO_OF.exec(e.quote)?.[1] ?? "") ? 2 : 1])) / (Number(parts[1]) + Number(parts[2]));
    // a peak given as a rate ("1,000 rps at peak") is that rate over the normal one
    if (field === "peakMultiplier" && PEAK_RATE.test(e.quote)) {
      const normal = stated.find((s) => s.field === "rps")?.value, rate = v;
      if (!normal || rate === null || rate < normal) { reject("a peak given as a rate needs a lower normal rate beside it"); continue; }
      v = Math.round((rate / normal) * 100) / 100;
      diagnostics.push({ severity: "info", code: "PEAK_FROM_RATE", message: `"${e.quote}" is ${v.toLocaleString("en-US")} times the normal rate.` });
    }
    if ((field === "completionWindowMin" || field === "peakDurationMin") && v === null) v = /\bhalf\s+an?\s+hour\b/i.test(e.quote) ? 0.5 : /\ban?\s+(?:hour|minute)\b/i.test(e.quote) ? 1 : null;
    if (v === null) { reject("the quote must hold exactly one number"); continue; }
    if (!UNIT_WORDS[field].test(e.quote) && !parts && !two && !other && !senders && !makes && !(field === "rps" && BARE_RATE.test(e.quote)) && !mostly && !(field === "readPct" && EVEN.test(e.quote)) && !(field === "peakMultiplier" && PEAK_RATE.test(e.quote))) { reject("no unit word for this field"); continue; }
    if ((field === "peakDurationMin" || field === "completionWindowMin") && /(?<![a-z])h(?:ou)?rs?\b/i.test(e.quote)) v = v * 60;
    if (field === "maxLatencyMs" && !/(?<![a-z])ms\b|milliseconds?/i.test(e.quote)) v = v * 1000;
    if (field === "readPct" && /%|percent/i.test(e.quote) && /\bwrites?\b/i.test(e.quote) && !/\breads?\b/i.test(e.quote)) v = 100 - v;
    if (field === "budget") {
      const per = budgetPeriod(requirement, e.quote);
      if (per) {
        v = Math.round((v / per.months) * 100) / 100;
        diagnostics.push({ severity: "info", code: "BUDGET_CONVERTED", message: `"${e.quote}" is a budget for a ${per.name}: it is used as $${v.toLocaleString("en-US")} a month.` });
      }
    }
    if (field === "rps" && !senders && !makes && !two) {
      const per = /\bmin(?:ute)?\b/i.test(e.quote) ? 60 : /\b(?:hour|hourly)\b/i.test(e.quote) ? 3600 : /\b(?:day|daily)\b/i.test(e.quote) ? 86_400 : /\b(?:week|weekly)\b/i.test(e.quote) ? 604_800 : /\b(?:month|monthly)\b/i.test(e.quote) ? 2_628_000 : 1;
      if (per > 1) {
        const exact = v / per;
        v = Math.ceil(exact);
        const about = exact < 10 && v !== exact ? `${exact.toLocaleString("en-US", { maximumFractionDigits: 2 })} (taken as ${v})` : v.toLocaleString("en-US");
        diagnostics.push({ severity: "info", code: "RATE_CONVERTED", message: `"${e.quote}" is an average of about ${about} requests a second${/req/i.test(e.quote) ? "" : ", counting each as one request"}. Busy hours run above the average: set the peak if you know it.` });
      }
    }
    const [lo, hi] = RANGES[field];
    if (v < lo || v > hi) { reject("out of range"); continue; }
    if (stated.some((s) => s.field === field)) { diagnostics.push({ severity: "warning", code: "AMBIGUOUS_VALUE", message: `Two quotes state ${field}; the first is used.` }); continue; }
    stated.push({ field, quote: e.quote, value: v });
  }
  return { stated, diagnostics };
}

/** The offline parser: finds quotes for the usual forms ("2,000 RPS", "10× peaks", "$3,000/month", "80% read", "200 ms", "4 KB"). */
export function parseRequirement(text: string): { field: DraftField; quote: string }[] {
  const out: { field: DraftField; quote: string }[] = [];
  const find = (field: DraftField, ...res: RegExp[]) => { for (const re of res) { const m = text.match(re); if (m) { out.push({ field, quote: m[0].trim() }); return; } } };
  // N is a number with an optional k, m or "million" that is not the start of a longer word ("$3,000 monthly")
  const N = String.raw`(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s*(?:k|m|thousand|million|billion)(?![a-z]))?|\b${IN_WORDS})`;
  const MONTH = String.raw`(?:\s*(?:\/|per|a|an|each|every)\s*(?:month|mo|year|yr|annum|quarter|week|day|hour)\b|\s*(?:monthly|yearly|annually|weekly|daily)\b)`;
  const re = (s: string) => new RegExp(s, "i");
  const both = twoRates(text);
  if (both) out.push({ field: "rps", quote: both.quote }, { field: "readPct", quote: both.quote });
  else find("rps", EACH_MAKES, re(String.raw`${N}\s*(?:rps\b|qps\b|req(?:uest)?s?\s*(?:per|\/|a|each|every)\s*(?:second|sec|s)\b)(?:\s+normally)?`),
    re(String.raw`${N}\s*(?:[a-z]+\s+)?(?:req(?:uest)?s?|events?|messages?|orders?|bookings?|transactions?|calls?|(?:page\s*)?views?|hits?|jobs?|uploads?|writes?|reads?|readings?|records?|updates?|pings?|payments?|quer(?:y|ies)|searches|clicks?|logins?|check-?ins?|tickets?|images?|photos?|files?|documents?|emails?|notifications?|measurements?|samples?|positions?|trips?|visits?)\s*(?:per|\/|a|an|each|every)\s*(?:second|sec|s|minute|min|hour|day|week|month)\b`), re(String.raw`${N}\s*(?:daily|hourly|weekly|monthly)\s+requests?\b`), re(String.raw`${N}\s*requests?\s+(?:daily|hourly|weekly|monthly)\b`));
  find("peakMultiplier", /(\d+(?:\.\d+)?)\s*(?:x|×|times)\s*(?:peaks?|spikes?|surges?|bursts?|traffic|(?:the\s+)?(?:normal|usual|average|baseline))\b/i,
    re(String.raw`\b(?:peaks?|spikes?|surges?|bursts?)\s+(?:(?:of|at|to|up|reach(?:es|ing)?|hits?|about|are|is)\s+){0,3}(?:\d+(?:\.\d+)?|${IN_WORDS})\s*(?:x\b|×|times\b|-?fold\b)`),
    re(String.raw`\b${IN_WORDS}\s*(?:x|×|times|-?fold)\s*(?:the\s+)?(?:peaks?|spikes?|surges?|bursts?|traffic|normal|usual|average|baseline)\b`),
    re(String.raw`\b(?:${MULTIPLE})\b(?:\s+[a-z]+){0,3}\s+(?:peaks?|spikes?|surges?|bursts?|busy|rush)\b`), re(String.raw`\b(?:peaks?|spikes?|surges?|bursts?|traffic|load)\s+(?:that\s+|can\s+|may\s+|will\s+)?(?:${MULTIPLE})\b`));
  if (!out.some((x) => x.field === "peakMultiplier")) find("peakMultiplier",
    // "3x evening peak", "double at lunchtime"
    /(\d+(?:\.\d+)?)\s*(?:x|×|times)\s+(?:[a-z]+\s+){1,2}(?:peaks?|spikes?|surges?|bursts?)\b/i,
    re(String.raw`\b(?:${MULTIPLE})\s+(?:at|during|over|in|on|around)\s+(?:the\s+)?(?:lunch\w*|dinner\w*|evenings?|mornings?|nights?|noon|midday|weekends?|holidays?|sales?|black\s+friday)\b`),
    re(String.raw`${N}\s*${RATE}\s+(?:at|in|during)\s+(?:the\s+|its\s+)?(?:peaks?(?:\s+(?:times?|hours?))?|busy\s+(?:times?|hours?)|rush\s+hours?)`), re(String.raw`${N}\s*${RATE}\s+(?:at|in|during|over|on|around)\s+(?:the\s+|its\s+|a\s+)?${BUSY_TIME}`), re(String.raw`\b(?:peak(?:s|ing)?|spik(?:es?|ing)|surg(?:es?|ing)|burst(?:s|ing)?)\s+(?:(?:of|at|to|up|reach(?:es|ing)?|hits?|about|are|is)\s+){0,3}${N}\s*${RATE}`));
  if (!out.some((x) => x.field === "peakMultiplier")) find("peakMultiplier", re(String.raw`\b(?:peaks?|spikes?|surges?|bursts?)\b[^.;\d$]{0,30}\d+(?:\.\d+)?\s*(?:x|×|times)(?![a-z0-9]|\s+(?:a|per|each|every)\s+(?:day|week|month))`));
  // "Black Friday 10x", "10x on launch day": a named busy time beside a bare multiple
  if (!out.some((x) => x.field === "peakMultiplier")) find("peakMultiplier", re(String.raw`\b(?:black\s+friday|cyber\s+monday|sales?(?:\s+days?)?|launch(?:\s+days?)?|holidays?|rush\s+hours?|weekends?|evenings?|busy\s+(?:days?|hours?|times?)|match\s+days?|season)\b\s*(?:(?:is|are|at|of|to|about|means|brings|sees|hits|reaches|around|up|:|-|–|=)\s*){0,3}(?:\d+(?:\.\d+)?|${IN_WORDS})\s*(?:x\b|×|times\b|-?fold\b)`),
    re(String.raw`(?:\d+(?:\.\d+)?|\b${IN_WORDS})\s*(?:x|×|times|-?fold)\s+(?:at|during|over|in|on|around)\s+(?:the\s+|a\s+)?(?:[a-z]+\s+)?(?:lunch\w*|dinner\w*|evenings?|mornings?|nights?|noon|midday|weekends?|holidays?|sales?|black\s+friday|cyber\s+monday|launch\w*|match\s+days?|busy\s+\w+)\b`));
  if (!out.some((x) => x.field === "rps")) find("rps", EACH_EVERY);
  // "users upload photos, 40 per second": what is counted stands before the number
  if (!out.some((x) => x.field === "rps")) find("rps", re(String.raw`(?<![$€£\d.,])${N}\s*(?:per|\/|a|each|every)\s*(?:second|sec|minute)\b`));
  // "10x when sales open"
  if (!out.some((x) => x.field === "peakMultiplier")) find("peakMultiplier", re(String.raw`(?:\d+(?:\.\d+)?|\b${IN_WORDS})\s*(?:x|×|times)\s+(?:when(?:ever)?|once|as\s+soon\s+as)\b`));
  // "six times that when a concert drops", "6x that at weekends"
  if (!out.some((x) => x.field === "peakMultiplier")) find("peakMultiplier", re(String.raw`(?:\d+(?:\.\d+)?|\b${IN_WORDS})\s*(?:x|×|times)\s+(?:that|this|as\s+much|as\s+many|more)\b(?=[^.;]{0,20}\b(?:when|at|during|on|in|over|if)\b)`));
  find("budget", re(String.raw`(?:usd\s*\$?|\$)\s*${N}${MONTH}?`), re(String.raw`${N}\s*(?:usd|dollars?)\b${MONTH}?`));
  // "75% cache-hit", "a cache hit rate of 75%", "75% of reads come from the cache": taken out before the share of reads is looked for
  const PCT = String.raw`\d+(?:\.\d+)?\s*(?:%|percent)`;
  find("cacheHitPct", re(String.raw`${PCT}\s+(?:(?:of\s+)?(?:the\s+|all\s+)?(?:reads?|requests?)\s+)?(?:(?:are|is|come|comes|served|answered)\s+){0,2}(?:from\s+|by\s+|in\s+)?(?:the\s+|a\s+)?cach(?:e|ed)\b(?:[\s-]*hits?)?(?:[\s-]+(?:rate|ratio))?`),
    re(String.raw`${PCT}\s+hit[\s-]+(?:rate|ratio)`), re(String.raw`\b(?:cache[\s-]+)?hits?[\s-]+(?:rate|ratio)\s*(?:(?:of|is|at|about|around|near|:|=)\s*){0,2}${PCT}`), re(String.raw`\bcache[\s-]+hits?\s*(?:(?:of|is|at|about|around|:|=)\s*){0,2}${PCT}`), re(String.raw`${PCT}\s+hits?\b`));
  const hit = out.find((x) => x.field === "cacheHitPct")?.quote, whole = text;
  if (hit) text = text.replace(hit, " ".repeat(hit.length));
  if (!both) find("readPct", EACH_OTHER, RATIO_OF, /\b(?:no|zero|without(?:\s+any)?)\s+(?:reads?|writes?)\b(?!\s+(?:replicas?|cop(?:y|ies)|access))/i, /\b(?:reads?|writes?)[\s-]only\b(?!\s+(?:replicas?|cop(?:y|ies)|access|users?|mode|nodes?))/i, /\b(?:all|only|purely)\s+(?:reads|writes)\b/i, EVEN, /\b\d+\s*(?::|to|\/)\s*\d+\s+reads?(?:\s*(?:to|:|\/|-)\s*writes?)?\b/i, /(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:of\s+(?:the\s+|all\s+|our\s+|its\s+)?(?:requests|traffic|calls|load|operations)\s+(?:are\s+|is\s+)?(?:for\s+)?)?reads?\b/i, /\breads?\s*(?:are|is|at|:|=)?\s*(\d+(?:\.\d+)?)\s*(?:%|percent)/i, /(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:of\s+(?:the\s+|all\s+|our\s+|its\s+)?(?:requests|traffic|calls|load|operations)\s+(?:are\s+|is\s+)?(?:for\s+)?)?writes?\b/i, MOSTLY);
  find("maxLatencyMs", re(String.raw`${N}\s*(?:ms|milliseconds?)\b`), /\b(?:under|below|within|less than|at most|max(?:imum)?(?: of)?)\s+\d+(?:\.\d+)?\s*(?:s|secs?|seconds?)\b/i,
    re(String.raw`\b(?:under|below|within|less than|at most|in)\s+${IN_WORDS}\s+seconds?\b`), /\b(?:(?:under|below|within|less than|at most|in)\s+)?(?:half|a\s+quarter\s+of)\s+a\s+second\b/i, /\b(?:under|below|within|less than|at most)\s+a\s+second\b/i, /\bsub-?second\b/i);
  if (!out.some((x) => x.field === "maxLatencyMs")) find("maxLatencyMs", /(?<=\b(?:percentile|p9[59]|latency|response\s+times?)\s+(?:(?:of|is|under|below|within|at|about|around)\s+){0,2})\d+(?:\.\d+)?\s*(?:s|secs?|seconds?)\b/i);
  text = whole;
  find("payloadKb", /(\d+(?:\.\d+)?)\s*(?:kb|kilobytes?)\b/i);
  find("completionWindowMin", re(String.raw`\b(?:within|in under|inside)\s+(?:\d+(?:\.\d+)?|${IN_WORDS}|an?)\s*(?:minutes?|mins?|hours?|hrs?)\b`));
  find("peakDurationMin", /\b(?:peaks?|spikes?|surges?|bursts?)\s+(?:that\s+)?(?:lasts?|lasting|for|of)\s+(?:about\s+)?\d+(?:\.\d+)?\s*(?:minutes?|mins?|hours?|hrs?)\b/i);
  if (!out.some((x) => x.field === "peakDurationMin")) find("peakDurationMin", /(?<=\b(?:peak(?:s|ing)?|spikes?|surges?|bursts?)\b[^.;]{0,40}\s)(?:for|lasting)\s+(?:about\s+)?\d+(?:\.\d+)?\s*(?:minutes?|mins?|hours?|hrs?)\b/i);
  // "10x for 2 hours", with no word for a peak between them
  if (!out.some((x) => x.field === "peakDurationMin") && out.some((x) => x.field === "peakMultiplier")) find("peakDurationMin", /(?<=\b\d+(?:\.\d+)?\s*(?:x|×|times|-?fold)\s+(?:[a-z]+\s+){0,4})(?:for|lasting)\s+(?:about\s+)?\d+(?:\.\d+)?\s*(?:minutes?|mins?|hours?|hrs?)\b/i);
  // "for 90 minutes" in the sentence that speaks of the peak, and "twelve match days a month", "every Sunday"
  if (out.some((x) => x.field === "peakMultiplier")) {
    const peak = out.find((x) => x.field === "peakMultiplier")!.quote, at = text.indexOf(peak), from = Math.max(text.lastIndexOf(".", at), text.lastIndexOf(";", at)) + 1, stop = /[.;](?=\s|$)/.exec(text.slice(at + peak.length)), near = text.slice(from, stop ? at + peak.length + stop.index : undefined);
    const inPeak = (field: DraftField, r: RegExp) => { const m = r.exec(near); if (m && !out.some((x) => x.field === field)) out.push({ field, quote: m[0].trim() }); };
    inPeak("peakDurationMin", re(String.raw`\b(?:for|lasting|lasts?)\s+(?:about\s+|around\s+|up\s+to\s+)?(?:\d+(?:\.\d+)?|half\s+an|${IN_WORDS}|an?)[\s-]*(?:minutes?|mins?|hours?|hrs?)\b`));
    inPeak("peaksPerMonth", re(String.raw`(?:\b\d+|\b${IN_WORDS})\s+(?:[a-z]+\s+){0,2}(?:days?|evenings?|nights?|mornings?|events?|games?|match(?:es)?|matchdays?|sales?|drops?|launch(?:es)?|peaks?|spikes?|surges?|concerts?|shows?|times)\s+(?:a|per|each|every)\s+(?:month|week)\b`));
    inPeak("peaksPerMonth", /(?<![$€£\d.,])\b\d{1,2}\s+(?:a|per|each|every)\s+(?:month|week)\b/i);
    inPeak("peaksPerMonth", /\b(?:every|each|on)\s+(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekends?)\b/i);
  }
  // "4 times a month" says how often the peak comes
  if (out.some((x) => x.field === "peakMultiplier") && !out.some((x) => x.field === "peaksPerMonth")) find("peaksPerMonth", /\b\d+\s*(?:x|×|times)\s+(?:a|per|each|every)\s+(?:month|week|day)\b/i, /\b(?:once|twice)\s+(?:a|per|each|every)\s+(?:month|week|day)\b/i);
  return out;
}

const UNIT_AFTER = new RegExp(String.raw`(?:\bx\b|\btimes\b|fold\b|percent|%|requests?|rps|users?|\bms\b|milliseconds?|seconds?|minutes?|hours?|\bkb\b|kilobytes?|dollars?|${MULTIPLE})`, "i");

/** Quantities in the requirement that no stated value used, so nothing the user wrote is dropped in silence. */
export function unreadQuantities(text: string, stated: StatedValue[]): ValidationIssue[] {
  // quotes may overlap ("6× spikes", "spikes lasting 30 minutes"), so each is found in the original text
  const chars = [...text.split("")];
  for (const s of stated) { const i = text.indexOf(s.quote); if (i >= 0) chars.fill("\u0000", i, i + s.quote.length); }
  // "p99" names a figure, not a quantity
  const rest = chars.join("").replace(/\bp\s?(?:95|99)\b|\b(?:95|99)(?:th)?[\s-]+percentile\b/gi, (m) => " ".repeat(m.length));
  const inWords = new RegExp(String.raw`\b(?:${IN_WORDS}\s*(?:x\b|times|-?fold|percent|%|requests?|rps|users?|ms|milliseconds?|seconds?|minutes?|hours?|kb|kilobytes?|dollars?)|(?:${MULTIPLE})|half\s+an?\s+(?:second|minute|hour)|${IN_WORDS}\s+[a-z]+)(?:\s+[a-z]+){0,2}`, "gi");
  // "two services" is a description; "twelve thousand patients" is a quantity
  const counts = (m: string) => UNIT_AFTER.test(m) || (readNumber(m) ?? 0) >= 10;
  return [...[...rest.matchAll(inWords)].filter((m) => counts(m[0])), ...rest.matchAll(/(?<![\w.,-])(?:(?:usd\s*)?[$€£]?\s*)\d(?:[\d,.]*\d)?(?:\s*(?:%|×|[a-z]+))?(?:\s+[a-z]+){0,2}/gi)].map((m) => ({
    severity: "warning" as const, code: "QUANTITY_NOT_USED", message: `"${m[0].trim().replace(/[.,]$/, "")}" was not used: ${/[€£]|\b(?:eur(?:os?)?|gbp|pounds?|inr|rupees?)\b/i.test(m[0]) ? "prices here are in US dollars. Set the budget in dollars under Traffic." : /\d\s*(?:x|×|times)\b|\b(?:doubl|tripl|quadrupl)/i.test(m[0]) ? "it is not clear what it multiplies. If it is the peak, set it beside the normal traffic." : "it matches none of the values a draft reads. Set it by hand if it matters."}`,
  }));
}

export type TemplateKind = "web" | "queue";

/** Nothing to read, so nothing to cache. */
const WRITES_ONLY = /\b(?:no\s+reads?(?!\s+(?:replicas?|cop(?:y|ies)|access))|writes?[\s-]only|(?:all|only|purely)\s+writes?)\b/i;
/** Needs the model has no place for: named, so that they are not left out in silence. */
const NOT_MODELLED = /\b(?:(?:two|three|several|multiple|many|\d+)\s+regions?|multi-?region|active[\s-]active|disaster\s+recovery|data\s+residency)\b/gi;
/** Parts a draft has no component for in this version: named, so that they are not left out in silence. */
const NOT_DRAFTED = /\b(elastic\s?search|open\s?search|cdn|cloudfront|waf|graphql|websockets?|kubernetes|eks|redshift|neptune|step\s+functions?|data\s+lake|spark|e-?mails?|sms|push\s+notifications?)\b/gi;

/** A fixed template changed to use the parts the requirement names and leave out the ones it refuses. */
export function adaptTemplate(kind: TemplateKind, text: string): { topology: DraftTopology; diagnostics: ValidationIssue[] } {
  const no = refusedParts(text).types, yes = namedParts(text).filter((t) => !no.includes(t));
  let nodes = TEMPLATES[kind].nodes.map((n) => ({ ...n })), edges = TEMPLATES[kind].edges.map((e) => ({ ...e }));
  const diagnostics: ValidationIssue[] = [];
  const say = (message: string) => diagnostics.push({ severity: "warning", code: "PART_NOT_USED", message });
  const setType = (key: string, type: string) => { const n = nodes.find((x) => x.key === key); if (n) n.type = type; };
  const drop = (key: string) => { nodes = nodes.filter((n) => n.key !== key); edges = edges.filter((e) => e.from !== key && e.to !== key); };
  // the service
  if (yes.includes("serverless") && !yes.includes("compute") || no.includes("compute")) { setType("api", "serverless"); setType("worker", "serverless"); }
  // the entry
  if (yes.includes("api_gateway") || no.includes("load_balancer")) setType("lb", "api_gateway");
  if (nodes.some((n) => n.key === "lb" && no.includes(n.type))) drop("lb");
  // the store
  if (yes.includes("nosql_db") && !yes.includes("relational_db") || no.includes("relational_db")) setType("db", "nosql_db");
  // files are the data when no database is named
  const filesOnly = yes.includes("object_storage") && !yes.includes("relational_db") && !yes.includes("nosql_db") && /\b(?:stor(?:e|ed|es|ing)|sav(?:e|ed|es|ing)|kept?|keep|writ(?:e|es|ten)|put)\b[^.;]{0,30}\b(?:in|to|on)\b/i.test(text) && !/\b(?:database|db|table|sql)\b/i.test(text);
  if (filesOnly) setType("db", "object_storage");
  // the queue
  if (yes.includes("message_broker") || no.includes("message_queue")) setType("queue", "message_broker");
  if (nodes.some((n) => n.key === "queue" && no.includes(n.type))) { drop("queue"); drop("worker"); edges = edges.map((e) => (e.from === "api" && e.to === "db" ? { ...e, traffic: "both" as const } : e)); }
  // the cache
  const strict = needsConsistency(text);
  if ((no.includes("memory_cache") || ((strict || WRITES_ONLY.test(text)) && !yes.includes("memory_cache"))) && nodes.some((n) => n.key === "cache")) { drop("cache"); edges = edges.map((e) => (e.from === "api" && e.to === "db" ? { ...e, traffic: "both" as const } : e)); }
  else if (yes.includes("memory_cache") && !nodes.some((n) => n.key === "cache")) {
    nodes.push({ key: "cache", type: "memory_cache" });
    edges = [...edges.filter((e) => !(e.from === "api" && e.to === "db")), { from: "api", to: "cache", mode: "sync", traffic: "read" }, { from: "cache", to: "db", mode: "sync", traffic: "read" }];
  }
  if (yes.includes("object_storage") && !filesOnly) { nodes.push({ key: "files", type: "object_storage" }); say("Object storage was added beside the database, and every request is assumed to use it once: set the share of requests that do on its connection."); edges.push({ from: "api", to: "files", mode: "sync", traffic: "both" }); }
  if (strict) {
    if (yes.includes("memory_cache")) say("The requirement asks for strong consistency and for a cache: reads that the cache answers may return old data.");
    else if (kind === "web" && !no.includes("memory_cache") && !WRITES_ONLY.test(text)) diagnostics.push({ severity: "info", code: "PART_NOT_USED", message: "No cache was added, because the requirement asks for strong consistency and a cache may return old data." });
    if (nodes.some((n) => getType(n.type)?.role === "datastore" && getType(n.type)!.attributes.consistency === "eventual")) say("The requirement asks for strong consistency, which the store it names does not give by default.");
    if (nodes.some((n) => getType(n.type)?.trait === "buffer")) say("The requirement asks for strong consistency, but writes wait in a queue: a read right after a write may not see it yet.");
  }
  const used = new Set(nodes.map((n) => n.type));
  for (const t of yes) if (!used.has(t)) say(`The requirement names ${getType(t)?.label ?? t}, which the template has no place for: add it on the canvas.`);
  for (const t of no) if (used.has(t)) say(`The requirement rules out ${getType(t)?.label ?? t}, but the template needs it: replace it on the canvas.`);
  for (const m of new Set([...text.matchAll(NOT_DRAFTED)].map((x) => x[0]))) say(`"${m}" was not added: a draft has no such component. Add it on the canvas if it is in the components list.`);
  for (const m of new Set([...text.matchAll(NOT_MODELLED)].map((x) => x[0]))) say(`"${m}" is not part of this draft: a design covers one region.`);
  return { topology: { nodes, edges }, diagnostics };
}

export function chooseTemplate(text: string): TemplateKind {
  if (/\b(?:telemetry|sensors?|devices?|readings?|events?|messages?|logs?)\b/i.test(text) && /\b(?:must\s+not|never|cannot|can['’]t|without|do\s+not|don['’]t)\s+(?:ever\s+)?(?:los(?:e|ing)|drop(?:ping)?|miss(?:ing)?)\b/i.test(text) && !refusedParts(text).types.includes("message_queue")) return "queue";
  return /\bprocess\w*\s+(?:[a-z]+\s+){0,2}(?:within|inside)\s+[^.;]{0,20}\b(?:minutes?|hours?)\b|\b(?:process|handl|stor|sav|writ|do|deal|work)\w*(?:\s+with)?(?:\s+[a-z]+){0,2}\s+later\b|\b(?:can|may)\s+(?:wait|be\s+delayed)\b|\b(queue|queued|async|asynchronous|asynchronously|event|events|stream|streaming|pipeline|batch|batches|kafka|in\s+the\s+background|background\s+(?:jobs?|work|tasks?|processing|workers?)|workers?)\b/i.test(refusedParts(text).rest) ? "queue" : "web";
}

/** Build the workload from stated values; every other field takes its fixed default, marked "assumed". */
export function buildForm(stated: StatedValue[], diagnostics: ValidationIssue[], requirement = ""): DraftForm {
  const fields: { field: DraftField; dflt: number | null }[] = [
    { field: "rps", dflt: WORKLOAD_DEFAULTS.rps }, { field: "readPct", dflt: WORKLOAD_DEFAULTS.readRatio * 100 }, { field: "payloadKb", dflt: WORKLOAD_DEFAULTS.avgPayloadKB },
    { field: "peakMultiplier", dflt: WORKLOAD_DEFAULTS.peakMultiplier }, { field: "budget", dflt: null }, { field: "maxLatencyMs", dflt: null },
    { field: "peakDurationMin", dflt: WORKLOAD_DEFAULTS.peakDurationMin }, { field: "completionWindowMin", dflt: WORKLOAD_DEFAULTS.completionWindowMin }, { field: "peaksPerMonth", dflt: WORKLOAD_DEFAULTS.peaksPerMonth },
  ];
  // "p99 under 300 ms": the limit is for that percentile, not for the average
  const stat = stated.some((s) => s.field === "maxLatencyMs") ? /\bp\s?(95|99)\b|\b(95|99)(?:th)?[\s-]+percentile\b/i.exec(requirement) : null;
  const latencyStat = stat ? (`p${stat[1] ?? stat[2]}` as "p95" | "p99") : undefined;
  // devices that send data mostly write, and the default is mostly reads: say so rather than size for the wrong thing
  const senders = !stated.some((x) => x.field === "readPct") && (EACH_EVERY.test(requirement) || new RegExp(String.raw`\b${SENDERS}\b[^.;]{0,60}\b(?:send|report|upload|emit|publish)\w*|\btelemetry\b|\bingest\w*|(?:per|a|each|every|\/)\s*(?:second|sec|minute|hour|day)\s+(?:are\s+|is\s+|being\s+)?(?:written|stored|saved|recorded|logged)\b`, "i").test(requirement));
  if (senders) fields.find((f) => f.field === "readPct")!.dflt = 20;
  if (senders) diagnostics.push({ severity: "warning", code: "READ_SHARE_ASSUMED", message: "The requirement describes devices or jobs that send data, but does not say how much of the traffic is reads. Four in five requests are taken as writes: set the share of reads under Traffic, or say \"writes only\"." });
  return { ...(latencyStat ? { latencyStat } : {}), stated, assumed: fields.filter((f) => !stated.some((s) => s.field === f.field)).map((f) => ({ field: f.field, value: f.dflt })), diagnostics };
}

export function formToWorkload(form: DraftForm): { workload: Workload; constraints: Constraints } {
  const v = (f: DraftField) => form.stated.find((s) => s.field === f)?.value ?? form.assumed.find((a) => a.field === f)?.value ?? null;
  return {
    workload: {
      rps: v("rps") ?? WORKLOAD_DEFAULTS.rps, readRatio: (v("readPct") ?? 80) / 100, avgPayloadKB: v("payloadKb") ?? 2, peakMultiplier: v("peakMultiplier") ?? 1,
      peakDurationMin: v("peakDurationMin") ?? 60, completionWindowMin: v("completionWindowMin") ?? 60, ...(form.stated.some((s) => s.field === "peaksPerMonth") ? { peaksPerMonth: v("peaksPerMonth")! } : {}),
    },
    constraints: { budgetMonthlyUSD: v("budget"), maxLatencyMs: v("maxLatencyMs"), ...(form.latencyStat && v("maxLatencyMs") !== null ? { latencyStat: form.latencyStat } : {}) },
  };
}

export interface DraftTopology { nodes: { key: string; type: string }[]; edges: { from: string; to: string; mode: "sync" | "async"; traffic: "read" | "write" | "both" }[] }

export const TEMPLATES: Record<TemplateKind, DraftTopology> = {
  web: {
    nodes: [{ key: "lb", type: "load_balancer" }, { key: "api", type: "compute" }, { key: "cache", type: "memory_cache" }, { key: "db", type: "relational_db" }],
    edges: [
      { from: "lb", to: "api", mode: "sync", traffic: "both" }, { from: "api", to: "cache", mode: "sync", traffic: "read" },
      { from: "cache", to: "db", mode: "sync", traffic: "read" }, { from: "api", to: "db", mode: "sync", traffic: "write" },
    ],
  },
  queue: {
    nodes: [{ key: "lb", type: "load_balancer" }, { key: "api", type: "compute" }, { key: "queue", type: "message_queue" }, { key: "worker", type: "compute" }, { key: "db", type: "relational_db" }],
    edges: [
      { from: "lb", to: "api", mode: "sync", traffic: "both" }, { from: "api", to: "queue", mode: "sync", traffic: "write" },
      { from: "queue", to: "worker", mode: "async", traffic: "write" }, { from: "worker", to: "db", mode: "sync", traffic: "write" },
      { from: "api", to: "db", mode: "sync", traffic: "read" },
    ],
  },
};

/** Validate an LLM topology (types, keys, at least one entry point). Returns an error message or null. */
export function validateTopology(t: DraftTopology): string | null {
  if (!t || !Array.isArray(t.nodes) || !Array.isArray(t.edges)) return "topology must have nodes and edges";
  if (t.nodes.length === 0 || t.nodes.length > 12) return "the topology must have 1 to 12 nodes";
  const keys = new Set<string>();
  for (const n of t.nodes) {
    if (!/^[A-Za-z]{1,24}$/.test(n.key)) return `node key '${n.key}' must be letters only`;
    if (keys.has(n.key)) return `duplicate key ${n.key}`;
    keys.add(n.key);
    const ty = getType(n.type);
    if (!ty || !ty.core) return `unknown type ${n.type}`;
  }
  for (const e of t.edges) {
    if (!keys.has(e.from) || !keys.has(e.to)) return `edge ${e.from}→${e.to} names a missing node`;
    if (e.from === e.to) return "an edge cannot join a node to itself";
    if (e.mode !== "sync" && e.mode !== "async") return "edge mode must be sync or async";
    if (!["read", "write", "both"].includes(e.traffic)) return "edge traffic must be read, write or both";
  }
  const hasIn = new Set(t.edges.map((e) => e.to));
  if (!t.nodes.some((n) => !hasIn.has(n.key) && t.edges.some((e) => e.from === n.key))) return "no entry point";
  return null;
}

/**
 * Size a draft within its stated budget and latency limit. When no sizing of this layout meets them, size for capacity
 * only and report the Sizer's claim, so the caller can hand off to the Architect (drafts were once sized
 * without the limits and landed INFEASIBLE while the rationale said the Sizer chose every size).
 */
export function sizeDraft(arch: Architecture): { architecture: Architecture; result: EngineResult; sizerClaim: string } {
  const within = size(arch, { mode: "optimise", enforceBudget: true, enforceLatency: true });
  if (within.architecture && within.result?.verdict === "FEASIBLE") return { architecture: within.architecture, result: within.result, sizerClaim: within.claim };
  const cap = size(arch, { mode: "optimise" });
  const sized = cap.architecture ?? arch;
  return { architecture: sized, result: runEngine(sized), sizerClaim: within.claim === "proven_infeasible" ? "proven_infeasible" : cap.claim };
}

/** What the Architect did for a draft that sizing alone could not make pass. */
export interface DraftHandoff { candidates: number; changes: string[]; verdict: "FEASIBLE" | "INFEASIBLE"; limiting: string | null;
  /** the closest design is shown because it costs less than the first one, not because the first one cannot carry the load */
  cheaper?: boolean;
  /** no design passes and the layout could not be sized at all: the Architect's closest sized design is shown instead */
  shownClosest?: boolean }

const overloaded = (r: EngineResult) => r.checks.some((c) => c.id === "capacity" && !c.passed);

/** A draft that fails after sizing goes to the deterministic Architect; its best design replaces the draft if it passes. */
/** What stops the design that is shown, in words: "the budget, and the largest cost is Orders database". */
function limitWords(r: EngineResult): string | null {
  const failed = r.checks.find((c) => !c.passed);
  if (!failed) return null;
  const check: string = failed.id, most = (of: (n: EngineResult["nodes"][number]) => number | null | undefined, among = r.nodes) => [...among].sort((a, b) => (of(b) ?? 0) - (of(a) ?? 0) || (a.nodeId < b.nodeId ? -1 : 1))[0]?.label;
  const part = check === "budget" ? most((n) => n.monthlyCost.value) : check === "latency" ? most((n) => n.latency.value, r.nodes.filter((n) => r.latency.criticalPath.includes(n.nodeId))) : r.nodes.find((n) => n.nodeId === failed.limiting?.nodeId)?.label;
  const [what, why] = ({ budget: ["the budget", "the largest cost is"], latency: ["the latency limit", "the slowest component is"], capacity: ["capacity", "the component that fills up first is"], drain: ["the time to clear a backlog", "the component that falls behind is"] } as Record<string, [string, string]>)[check] ?? [check, "the component is"];
  const also = r.checks.filter((c) => !c.passed && c !== failed).map((c) => ({ budget: "the budget", latency: "the latency limit", capacity: "capacity", drain: "the time to clear a backlog", limits: "an AWS limit" } as Record<string, string>)[c.id] ?? c.id);
  return `what stops it is ${what}${part ? `, and ${why} ${part}` : ""}${also.length ? `; it misses ${also.join(" and ")} too` : ""}`;
}

/** The limits a requirement sets in words: a budget, a response time, and that losing one machine must not stop it. */
export function statedLimits(text: string): { constraints: Partial<Constraints>; words: string[] } {
  const constraints: Partial<Constraints> = {}, words: string[] = [];
  for (const s of checkStated(text, parseRequirement(text).filter((x) => x.field === "budget" || x.field === "maxLatencyMs")).stated) {
    const at = text.indexOf(s.quote), before = text.slice(0, at), after = text.slice(at + s.quote.length);
    // an amount alone may be what is paid today
    if (!/\b(?:under|below|within|at\s+most|less\s+than|max\w*)\b/i.test(s.quote) && !/\b(?:under|below|within|at\s+most|(?:no\s+more|less|lower)\s+than|max\w*|up\s+to|budget|limit|cap)\b[^.;\d]{0,20}$/i.test(before) && !/^\s*(?:(?:a|per)\s+month\s+)?(?:budget|limit|cap|max\w*|or\s+(?:less|under|faster))\b/i.test(after)) continue;
    if (s.field === "budget") { constraints.budgetMonthlyUSD = s.value; words.push(`a budget of $${s.value.toLocaleString("en-US")} a month`); }
    else { constraints.maxLatencyMs = s.value; words.push(`a latency of ${s.value.toLocaleString("en-US")} ms`); }
  }
  const survives = /\b(?:surviv\w*|tolerat\w*|withstand\w*|cope\w*\s+with|keep\w*\s+(?:working|running)\s+(?:after|through|despite|when|if))\b[^.;]{0,40}\b(?:los\w+|fail\w*|crash\w*|dies|goes\s+down)\b|\b(?:los\w+|fail\w+|crash\w*)\s+(?:of\s+)?(?:one|a|any)\s+(?:single\s+)?(?:machine|server|copy|replica|instance|node)\b[^.;]{0,30}\b(?:must|should|may|can)\s*(?:not|n't)\b|\bno\s+single\s+points?\s+of\s+failure\b/i.exec(text);
  if (survives && !/\b(?:not|n't|never|no\s+need|needn't)\b[^.;]{0,20}$/i.test(text.slice(0, survives.index))) { constraints.requireN1 = true; words.push("it must survive losing one replica of any component"); }
  return { constraints, words };
}

export async function draftWithArchitect(built: { architecture: Architecture; result: EngineResult; sizerClaim: string }, requirement: string, pause?: () => Promise<void>): Promise<{ architecture: Architecture; result: EngineResult; sizerClaim: string; handoff: DraftHandoff | null }> {
  if (built.result.verdict !== "INFEASIBLE") return { ...built, handoff: null };
  let r = await runArchitect(built.architecture, { pause, requirement, ownLimits: true }), hopeless: string | null = null;
  if (r.proof === "workload") {
    // the traffic alone costs more than the budget, so nothing was tried: still show a design that carries the load
    hopeless = `${r.explanation.charAt(0).toLowerCase()}${r.explanation.slice(1).replace(/\. No design.*$/, "")}`;
    const own = built.architecture.constraints;
    r = await runArchitect({ ...built.architecture, constraints: { ...own, budgetMonthlyUSD: null } }, { pause, requirement, ownLimits: true });
    if (r.best) { const best = { ...r.best, constraints: own }; r = { ...r, best, bestResult: runEngine(best), verdict: "INFEASIBLE" }; }
  }
  const handoff: DraftHandoff = {
    candidates: designsTried(r.ledger), changes: r.changes, verdict: r.verdict,
    limiting: limitWords(built.result),
  };
  if (r.verdict === "FEASIBLE" && r.best && r.bestResult) return { architecture: { ...r.best, name: built.architecture.name }, result: r.bestResult, sizerClaim: built.sizerClaim, handoff };
  // nothing passes: a design that carries the load but misses a limit is a better start than one no size can carry, and
  // of two that are only over the budget, the cheaper one
  const overBudget = (x: EngineResult) => x.checks.every((c) => c.passed || c.id === "budget");
  const has = (a: Architecture, t: string) => a.nodes.some((n) => getType(n.type)?.id === t);
  const keepsNamed = !!r.best && namedParts(requirement).every((t) => !has(built.architecture, t) || has(r.best!, t)); // "on Lambda" stays on Lambda
  if (r.best && r.bestResult && !overloaded(r.bestResult) && (overloaded(built.result) || (keepsNamed && overBudget(built.result) && overBudget(r.bestResult) && r.bestResult.monthlyCost.value! < built.result.monthlyCost.value!))) {
    return { architecture: { ...r.best, name: built.architecture.name }, result: r.bestResult, sizerClaim: built.sizerClaim, handoff: { ...handoff, limiting: hopeless ?? limitWords(r.bestResult), shownClosest: true, ...(overloaded(built.result) ? {} : { cheaper: true }) } };
  }
  return { ...built, handoff };
}

/** The draft's sizing, said plainly and only as far as it is true. Written by code. */
export function draftSizingNote(sizerClaim: string, result: EngineResult, handoff: DraftHandoff | null, diagnostics: ValidationIssue[] = []): string {
  const unread = diagnostics.filter((d) => d.code === "STATED_VALUE_REJECTED" || d.code === "QUANTITY_NOT_USED" || d.code === "AMBIGUOUS_VALUE");
  const note = sizingNote(sizerClaim, result, handoff);
  return unread.length ? `${note} "Stated limits" means the ones that were read: ${unread.length === 1 ? "one quantity in the requirement was" : `${unread.length} quantities in the requirement were`} not used (see the notes), so check the workload and limits before relying on this.` : note;
}
function sizingNote(sizerClaim: string, result: EngineResult, handoff: DraftHandoff | null): string {
  const limited = [result.figures["input.budget"], result.figures["input.max_latency"]].some((f) => f && f.value !== null);
  const limits = limited ? "meet the stated limits" : "carry the load";
  if (!handoff) return result.verdict === "FEASIBLE" ? (limited ? "Every size was chosen by the Sizer within the stated limits." : "Every size is the cheapest the Sizer found that carries the load; no budget or latency limit was stated.") : "The draft could not be run cleanly; see the diagnostics.";
  if (handoff.verdict === "FEASIBLE") {
    return `Sizing alone could not ${limits}${sizerClaim === "proven_infeasible" ? " (the Sizer proved it for this layout)" : ""}, so the Architect checked ${handoff.candidates} designs and changed the design: ${handoff.changes.length ? handoff.changes.join("; ") : "resizing only"}. Its design passes every check.`;
  }
  return `Neither sizing nor the Architect's ${handoff.candidates} designs ${limits}${handoff.limiting ? ` (${handoff.limiting})` : ""}. ${handoff.shownClosest ? `${handoff.cheaper ? "What is shown carries the load for less than the first layout: it is the closest design" : "No size of the first layout can carry the load, so what is shown is the closest design"} the Architect sized${handoff.changes.length ? ` (${handoff.changes.join("; ")})` : ""}` : overloaded(result) ? "No size of this layout can carry the load, so the draft is shown at its starting sizes" : "The draft is shown sized for capacity only"}: relax a limit or change the design.`;
}

/** Places a draft's parts: a column for each step a request takes, left to right, with room between the cards for each
 *  connection's figure. A column that a longer connection passes is moved up, so the line stays in view;
 *  a long column moves by half a row alone, so that each part stays beside the one that calls it. */
const MAX_COLUMNS = 8;
const MAX_IN_COLUMN = 12;
export function layOut(nodes: ArchNode[], edges: ArchEdge[]): void {
  const col = new Map(nodes.map((n) => [n.id, 0]));
  for (let round = 0; round < nodes.length; round++) for (const e of edges) if (col.get(e.to)! <= col.get(e.from)! && col.get(e.from)! + 1 < nodes.length) col.set(e.to, col.get(e.from)! + 1);
  const passed = new Set<number>();
  for (const e of edges) for (let c = col.get(e.from)! + 1; c < col.get(e.to)!; c++) passed.add(c);
  const columns = new Map<number, ArchNode[]>();
  for (const n of nodes) columns.set(col.get(n.id)!, [...(columns.get(col.get(n.id)!) ?? []), n]);
  // within a column, parts stand in the order of what leads to them and of what they lead to, so that fewer lines cross
  const place = new Map<string, number>();
  const settle = () => { for (const g of columns.values()) g.forEach((n, i) => place.set(n.id, i - (g.length - 1) / 2)); };
  settle();
  const last = Math.max(...columns.keys(), 0);
  for (let pass = 0; pass < 4; pass++) for (let k = 0; k <= last; k++) {
    const g = columns.get(pass % 2 ? last - k : k);
    if (!g || g.length < 2) continue;
    const near = new Map(g.map((n) => {
      const at = edges.flatMap((e) => (pass % 2 ? (e.from === n.id ? [e.to] : []) : e.to === n.id ? [e.from] : [])).map((id) => place.get(id)!);
      return [n.id, at.length ? at.reduce((x, y) => x + y, 0) / at.length : place.get(n.id)!];
    }));
    g.sort((a, b) => near.get(a.id)! - near.get(b.id)! || place.get(a.id)! - place.get(b.id)!);
    settle();
  }
  // a long chain wraps onto rows, so that it can be read without zooming far out
  // a very long column becomes several side by side, every other one half a step lower, so that lines pass between cards
  if (Math.max(...[...columns.values()].map((g) => g.length), 0) > MAX_IN_COLUMN) {
    const strips = [...columns].sort(([a], [b]) => a - b).flatMap(([, g]) => { const n = Math.ceil(g.length / MAX_IN_COLUMN), size = Math.ceil(g.length / n); return Array.from({ length: n }, (_, k) => ({ part: g.slice(k * size, (k + 1) * size), lower: n > 1 && k % 2 === 1 })); });
    const most = Math.max(...strips.map((x) => x.part.length));
    strips.forEach((x, k) => x.part.forEach((n, i) => { n.position = { x: 290 * k, y: 200 + 150 * (i + Math.floor((most - x.part.length) / 2)) + (x.lower ? 75 : 0) }; }));
    return;
  }
  const wide = Math.max(...columns.keys(), 0) + 1, perRow = Math.ceil(wide / Math.ceil(wide / MAX_COLUMNS));
  const rowHeight = 150 * Math.max(...[...columns.values()].map((g) => g.length), 1) + 170;
  // beside a long column, a short one stands at its middle rather than at its top
  const tallest = Math.max(...[...columns.values()].map((g) => g.length), 1), down = (g: ArchNode[]) => (tallest > 4 ? Math.floor((tallest - g.length) / 2) : 0);
  for (const [c, group] of columns) group.forEach((n, i) => { n.position = { x: 290 * (c % perRow), y: 200 + rowHeight * Math.floor(c / perRow) + 150 * (i + down(group)) - (passed.has(c) ? (group.length > 3 ? 75 : group.length > 1 ? 75 * (group.length - 1) + 75 : 130) : 0) }; });
}

/** Assign ids and labels, fill settings from registry defaults, size within the stated limits (sizeDraft), run. */
export function buildDraft(t: DraftTopology, form: DraftForm, name = "AI draft"): { architecture: Architecture; result: EngineResult; sizerClaim: string } {
  const hit = form.stated.find((s) => s.field === "cacheHitPct")?.value;
  const counters: Record<string, number> = {};
  const idOf = new Map<string, string>();
  const nodes: ArchNode[] = t.nodes.map((n) => {
    const ty = getType(n.type)!;
    counters[ty.idPrefix] = (counters[ty.idPrefix] ?? 0) + 1;
    const id = `${ty.idPrefix}${counters[ty.idPrefix]}`;
    idOf.set(n.key, id);
    const config: ArchNode["config"] = {};
    if (ty.settings.storageGb !== undefined) config.storageGb = ty.settings.storageGb;
    if (ty.settings.hitRatio) config.cacheHitRatio = hit === undefined ? ty.settings.hitRatio : hit / 100;
    return { id, type: ty.id, label: `${ty.label} (${n.key})`, tier: { instanceSize: ty.defaultTier, replicas: 1 }, config };
  });
  const edges: ArchEdge[] = t.edges.map((e) => ({ from: idOf.get(e.from)!, to: idOf.get(e.to)!, mode: e.mode, traffic: e.traffic, ratio: 1 }));
  layOut(nodes, edges);
  const { workload, constraints } = formToWorkload(form);
  const arch: Architecture = { id: "draft", name, profile: "production", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION, nodes, edges, workload, constraints };
  return sizeDraft(arch);
}

/** Settings of the drafted parts that nobody stated, for the form that marks what was assumed. */
export function assumedSettings(a: Architecture): { field: "cacheHitPct" | "storageGb"; value: number }[] {
  const hit = a.nodes.find((n) => n.config.cacheHitRatio !== undefined)?.config.cacheHitRatio, gb = a.nodes.find((n) => n.config.storageGb !== undefined)?.config.storageGb;
  return [...(hit !== undefined ? [{ field: "cacheHitPct" as const, value: Math.round(hit * 10000) / 100 }] : []), ...(gb !== undefined ? [{ field: "storageGb" as const, value: gb }] : [])];
}

/** The size of a surge a question gives in words ("five times", "fivefold", "traffic doubles"), or null. */
export function multipleInWords(text: string): number | null {
  const n = new RegExp(String.raw`\b(${IN_WORDS})\s*(?:times|x\b|-?fold)`, "i").exec(text);
  if (n) return wordsToNumber(n[1]);
  const m = new RegExp(String.raw`\b(?:${MULTIPLE})\b`, "i").exec(text);
  return m ? (/^d|^tw/i.test(m[0]) ? 2 : /^t/i.test(m[0]) ? 3 : 4) : null;
}

/** Fallback draft with no LLM: parser + a fixed template, labelled "template". */
export function templateDraft(requirement: string) {
  const { stated, diagnostics } = checkStated(requirement, parseRequirement(requirement));
  diagnostics.push(...unreadQuantities(requirement, stated));
  const kind = chooseTemplate(requirement);
  const { topology, diagnostics: parts } = adaptTemplate(kind, requirement);
  diagnostics.push(...parts);
  const form = buildForm(stated, diagnostics, requirement);
  const built = buildDraft(topology, form, `Draft (${kind} template)`);
  if (stated.some((s) => s.field === "cacheHitPct") && !built.architecture.nodes.some((n) => n.config.cacheHitRatio !== undefined)) diagnostics.push({ severity: "warning", code: "QUANTITY_NOT_USED", message: "A cache hit ratio is stated, but this draft has no cache for it." });
  return { ...built, form, topology, template: kind, label: "template" as const };
}
