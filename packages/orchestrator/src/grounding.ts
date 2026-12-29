// The grounding gate (rules GG1–GG8, plus the number-word block). Every piece of LLM prose passes through it
// before it is shown as an answer (the step ledger keeps refused replies too, marked as such). Prose is Markdown with tokens: {{f1}} figure, {{cmp1}} comparison, {{node:db1}},
// {{verdict:a}}, {{m1}} mutation. A numeral reaches the screen only through a token.
import type { EngineResult, GroundingCheck, PValue, TokenRef, Architecture } from "@systemcraft/shared";
import { tierName } from "@systemcraft/engine";
import { BASE_PRICE_BOOK, REGISTRY } from "@systemcraft/knowledge";
import { unknownWords } from "./vocabulary";
import { checkMeaning, type RunInfo } from "./meaning";

export const TOKEN_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const HANDLE_RE = /^(f\d{1,3}|cmp\d{1,3}|m\d{1,3})$/;

/** GG8 limits. Prose over these is rejected before any other rule runs, so no regex ever sees a huge input. */
export const MAX_PROSE_CHARS = 4000;
export const MAX_PROSE_TOKENS = 60;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Fixed glossary of names that contain digits (GG3): removed before the numeral test. */
const GLOSSARY = [/\bHTTP\/2\b/g, /\bL[47]\b/g, /\bEC2\b/g, /\bS3\b/g, /\bgp3\b/g, /\bN\+1\b/g, /\bM\/M\/1\b/g, /\bp(?:95|99)\b/g, /\b(?:95|99)th\s+percentile\b/g];

/**
 * Exact catalogue names that contain digits: chart row ids (vm.t4g.micro), their display form (vm_t4g_micro) and the bare
 * instance name (t4g.micro). Anchored to the price book, so "db.4200" or "USD-322-t3.x" are not names and stay blocked.
 */
const CATALOGUE_NAMES: string[] = [...new Set(BASE_PRICE_BOOK.rows.flatMap((r) => [r.id, tierName(r.id), r.id.replace(/^vm\./, "")]).filter((x) => /\d/.test(x)))]
  .sort((a, b) => b.length - a.length);
const CATALOGUE_RE = CATALOGUE_NAMES.length ? new RegExp(`(?<![A-Za-z0-9_.~-])(?:${CATALOGUE_NAMES.map(escapeRe).join("|")})(?![A-Za-z0-9_])`, "g") : null;

/** Format characters (soft hyphen, zero-width space/joiner, bidi marks …) can hide a banned word; they are removed. */
const FORMAT_CHARS = /\p{Cf}/gu;

/** Latin look-alikes from Cyrillic and Greek, folded before the word rules (one code unit each, so indexes keep). */
const CONFUSABLES: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ӏ": "l", "һ": "h", "ԛ": "q", "ԝ": "w",
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "І": "I", "Ј": "J", "Ѕ": "S",
  "α": "a", "ε": "e", "ι": "i", "ο": "o", "ν": "v", "κ": "k", "ρ": "p", "τ": "t", "υ": "u", "χ": "x",
  "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X",
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "g");
export const foldConfusables = (s: string) => s.replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] ?? c);

/** A quantity character: any numeral (including Roman numerals and other scripts), currency, percent or multiplication sign. */
const QTY_CHAR = /[\p{N}\p{Sc}%‰‱∞×✕✖\u{1F51F}\u{1F4AF}\u{1F522}\u2680-\u2685\u{1F030}-\u{1F093}\u{1F0A1}-\u{1F0FF}]/u;

/** Multiplier and magnitude words a model might use to smuggle a quantity past GG3. */
export const NUMBER_WORDS = [
  "twice", "thrice", "half", "halves", "halve", "halved", "halving", "double", "doubled", "doubles", "doubling", "triple", "tripled", "triples", "tripling",
  "quadruple", "quadrupled", "quadruples", "quadrupling", "dozen", "dozens", "percent", "percentage", "hundred", "hundreds", "thousand", "thousands", "million", "millions", "billion", "billions",
  "quadruply", "doubly", "triply", "treble", "trebled", "trebles", "trebling", "umpteen", "zillion", "zillions", "trillion", "trillions", "gazillion", "myriad", "threescore", "fourscore", "halfway",
  "quad", "fiver", "tenner", "tenners", "triplicate", "quadruplicate", "quartet", "quintet", "sextet", "octet", "duo", "trio",
  "twofold", "threefold", "fourfold", "fivefold", "tenfold", "hundredfold",
];
const TENS = "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety";
const UNITS = "one|two|three|four|five|six|seven|eight|nine";
/** Phrases that state a quantity without a banned single word: "per cent", "a factor of", compound cardinals ("seventy-five"). */
const NUMBER_PHRASES = [`per\\s*cent`, `per\\s*mille`, `basis\\s+points?`, `factor\\s+of`, `(?:${TENS})[\\s-]+(?:${UNITS})`, `\\w+-fold`, `quarter(?:s|ed|ing)?\\s+(?:the|its|your|our|that|this)`, `half(?:ed|s|ing)`,
  // a word spelled out letter by letter
  `[a-z](?:[-.][a-z]){2,}`];
const NUMBER_WORD_RE = new RegExp(`\\b(?:${NUMBER_WORDS.join("|")}|${NUMBER_PHRASES.join("|")})\\b`, "gi");
/** A noun that only ever counts something here: money, time, a rate or a size. Every figure token carries its own unit, so
 *  such a noun needs no other word before it than the ones listed ("a month", "per second", "peak hours", "{{f1}} a month").
 *  Anything else ("umpteen dollars", "zero dollars", "MCC seconds") is a quantity in words, whatever the word. */
const UNIT_NOUN = "dollars?|usd|bucks?|cents?|euros?|pounds?|quid|grand|ms|millis(?:econds?)?|seconds?|minutes?|hours?|days?|weeks?|months?|years?|rps|qps|tps|(?:giga|mega|tera|kilo|peta)(?:bytes?|bits?)|gigs?|megs?|teras?|[gmtkp]i?b|[gmtk]bps|watts?|(?:giga|mega)?hertz|[gm]hz";
const BEFORE_UNIT = new Set(("a an per each every the this that these those whole full entire all any some no same single last next first second busy busiest quiet peak normal off-peak calendar billing maintenance rush opening working few more extra additional "
  + "of in for by within over during and or to at on from until after before between than over its your our their most many such long short quieter busier dollar minute hour day week month year").split(" "));
const UNIT_RE = new RegExp(`(?<![^\\s.,;:!?()*])([^\\s.,;:!?()*]{1,40})[\\s*-]+(?:${UNIT_NOUN})\\b`, "gi");
/** money has no harmless use in words at all: "a buck", "tens of dollars" */
const MONEY_WORD_RE = /\b(?:dollars?|bucks?|cents?|euros?|quid|c-notes?|fortunes?|peanuts)\b/gi;
/** "takes an hour", "within a minute": a length of time given in words */
const DURATION_RE = /\b(?:takes?|taking|took|lasts?|lasting|within|under|over|about|around|nearly|almost|roughly|only|just|after|every[ ]{1,2}other|adds?|saves?|costs?)[ ]{1,2}(?:an?|one|another|the[ ]{1,2}best[ ]{1,2}part[ ]{1,2}of[ ]{1,2}an?)[ ]{1,2}(?:millisecond|second|minute|hour|day|week|month|year)s?\b/gi;
/** A figure given by a word or a name that is none: "it costs one", "takes p50 ms", "costs L7", "a K a month", "a hexagon of
 *  servers". The names themselves are allowed ("at the p95", "an L7 load balancer"), so only their use as an amount is. */
const AMOUNT_RE = /\b(?:costs?|takes?|saves?|pays?|adds?|spends?)\s+(?:about\s+|only\s+|just\s+)?(?:one|p\s?\d\d|l\d|s3|h2)\b(?=\s*(?:ms\b|[.,;:!?)]|$))|\b(?:costs?|latency|total|bill|price|time|load|utili[sz]ation|ratio|delay)\s+(?:is|are|was|of|at)\s+(?:about\s+|only\s+|just\s+)?(?:one|p\s?\d\d|l\d|s3|h2)\b(?=\s*(?:ms\b|[.,;:!?)]|$))|\ban?\s+[km]\s+(?:a|per|each|every)\b|\b(?:penta|hexa|hepta|octa|nona|deca|dodeca)gons?\b/gi;
/** no charge is a claim about a price */
const FREE_RE = /\b(?:costs?\s+(?:you\s+)?nothing|(?:is|are|comes?|be)\s+(?:completely\s+|entirely\s+|totally\s+)?(?:for\s+)?free\b(?!\s+(?:to|of|from|for))|free\s+of\s+charge|(?:at|for)\s+no\s+(?:extra\s+|additional\s+)?(?:cost|charge))\b/gi;
/** Every fraction, ordinal from the fourth on, and collective noun that states a number. */
const PART_RE = new RegExp([
  "\\b(?:[a-z]+[\\s-])?(?:fourths|fifths|sixths|sevenths|eighths|ninths|tenths|twelfths|sixteenths|hundredths|thousandths|millionths)\\b",
  "\\b(?:fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|fortieth|fiftieth|sixtieth|seventieth|eightieth|ninetieth|hundredth|thousandth|millionth)\\b",
  "\\b(?:tens|scores|a\\s+gross|a\\s+score|a\\s+brace)\\s+of\\b", "\\bas\\s+(?:much|many)\\s+again\\b", "\\bzero\\b(?!-)", "\\bnil\\b", "\\bnought\\b",
  "\\bthe\\s+(?:price|cost|bill)\\s+of\\s+(?:a|one)\\b",
].join("|"), "gi");
/** Roman numerals before the thing they count, in either case and at any length ("viii replicas", "XL replicas"). */
const ROMAN_COUNT_RE = /\b(?=[ivxlcdm]{2,}\b)m{0,4}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})(?=\s+(?:more\s+|extra\s+)?(?:replicas?|cop(?:y|ies)|instances?|nodes?|servers?|machines?|tasks?|shards?|partitions?|brokers?|requests?|users?|times|dollars?|seconds?|minutes?|hours?|percent)\b)/gi;
/** The answer is in English. Another script could carry any number unseen, so its letters are refused outright. */
const OTHER_SCRIPT_RE = /(?![\p{Script=Latin}\p{Script=Greek}ªº])\p{L}[\p{L}\p{M}]*/gu;
/** Uses of a number word that count nothing. */
const HARMLESS_RE = /\b(?:(?:sold|sell|booked|book|charged?|billed|spent|reserved?|paid|processed|sent|delivered|counted)\s+twice(?=\s*(?:[.,;:!?)*]|$))|double[\s-]book(?:ing|ings|ed|s)?|double[\s-]check(?:s|ed|ing)?|double[\s-]entry|half[\s-](?:open|closed|duplex)|zero[\s-]trust|scal(?:e|es|ed|ing)\s+(?:down\s+)?to\s+zero|day[\s-]to[\s-]day|month[\s-]to[\s-]month|minute[\s-]by[\s-]minute|second\s+(?:option|run|design|choice|one)|years?\s+ago|in\s+a\s+few\s+(?:days?|weeks?|months?|years?)|several\s+times\s+a)\b/gi;
/**
 * Counting words. Listing what they may not stand before always left a way through ("nine in ten reads", "six databases",
 * "ten to one"), so each of them above one is refused, wherever it stands, and what may be said is listed instead:
 * counting the answer's own parts ("two options"), and pointing back at them ("the two differ").
 */
const COUNT_RE = /\b(?:twos?|threes?|fours?|fives?|six(?:es)?|sevens?|eights?|nines?|tens?|elevens?|twel(?:ve|ves)|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twent(?:y|ies)|thirt(?:y|ies)|fort(?:y|ies)|fift(?:y|ies)|sixt(?:y|ies)|sevent(?:y|ies)|eight(?:y|ies)|ninet(?:y|ies)|couple|thirds)\b/gi;
const ANSWER_PART = "options?|choices|alternatives|designs|runs|reasons|ways|changes|trade-?offs|candidates|approaches|steps|things|risks|questions|concerns";
const OWN_COUNT_RE = new RegExp([
  `\\b(?:two|three|four)\\s+(?:(?:other|remaining|different|main|possible|cheapest|passing|failing)\\s+)?(?:${ANSWER_PART})\\b(?!\\s+(?:in|out|per|for|to)\\b)`,
  "\\b(?:either|neither|both|which|cheaper|dearer|faster|slower|better|safer|simpler|smaller|larger|cheapest|best|first|last)\\s+of\\s+(?:the|these|those)\\s+(?:two|three)\\b", "(?<!\\bto\\s+)\\b(?:the|these|those|all|other|between)\\s+(?:two|three)\\b(?!\\s+(?:is|does|has)\\b|\\s+(?:are|would\\s+be|will\\s+be|do|would|can|will)\\s+(?:\\w+\\s+)?(?:enough|sufficient|plenty|needed|required|necessary|do|suffice|carry|cope|handle))(?=\\s*(?:[.,;:!?)]|$|(?:are|differ|cost|pass|fail|have|share|trade|do|does|would|can|both|together)\\b))",
  "\\btwo[\\s-]phase\\s+commit\\b", "\\btwo\\s+(?:systems|stores|databases)\\s+(?:to\\s+run|side\\s+by\\s+side|at\\s+once|in\\s+step|during)\\b", "\\b(?:two|three)[\\s-]tier\\b", "\\bthree-way\\s+(?:trade|choice|tie)\\b", "\\bone[\\s-]to[\\s-](?:one|many)\\b",
].join("|"), "gi");
/** "one" is an article more often than a count, so it is refused only where it counts: a share ("one in", "one out of"),
 *  the size of a part ("one replica", though losing one is fine), and "dual-node" in the same sense. */
const ONE_RE = /\b(?:one|a\s+single)\s+(?:in|out\s+of|of\s+every|for\s+every|per)\b(?!\s+(?:the|place|go|region|step)\b)|(?<!\b(?:los(?:e|es|ing)|loss\s+of|without|lost|than|fails?|failing)\s+)\b(?:one|a\s+single)\s+(?:(?:more|extra|additional|further|spare)\s+)?(?:replica|copy|instance|server|machine|shard|broker|core|node|partition|v?cpu)\b(?!\s+(?:lost|down|gone|fewer|less|fails|at\s+a\s+time)\b)|\ban?\s+(?:second|third)\s+(?:replica|copy|instance|server|machine|shard|broker|core|node|partition|database|cache|queue|region)\b|\btwin\b|\bdual[\s-](?:cores?|nodes?|replicas?|regions?|az|zones?|servers?|instances?)\b|\bzero[\s-]+(?:cost|latency|dollars?|ms|milliseconds?|load|headroom)\b/gi;
const CARDINAL_RE = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty)\b/gi;

/**
 * Spelled-out quantities ("sixteen replicas", "three times as much", "a third", "sevenfold", "four grand"), reported as
 * the whole phrase. COUNT_RE refuses any counting word these leave.
 */
const SMALL = "two|three|four|five|six|seven|eight|nine|ten|a\\s+couple\\s+of|a\\s+few|several";
const TEEN = "eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen";
const QTY_UNIT = [
  "times", "x", "replicas?", "cop(?:y|ies)", "instances?", "nodes?", "servers?", "machines?", "tasks?", "containers?", "shards?", "partitions?",
  "cores?", "v?cpus?", "brokers?", "ms", "millis(?:econds?)?", "seconds?", "secs?", "minutes?", "mins?", "hours?", "hrs?", "days?", "weeks?", "months?",
  "dollars?", "usd", "bucks", "cents?", "grand", "k", "requests?", "rps", "qps", "tps", "gb", "mb", "tb", "kb", "gigabytes?", "megabytes?", "terabytes?",
  "percent", "points?", "users?", "tenants?", "messages?", "queries", "transactions?", "nines",
].join("|");
const QUANTITY_PHRASE_RE = new RegExp([
  // a cardinal (not "one") followed within two words by a unit: "sixteen replicas", "three times as much", "four grand"
  // (or joined to it: "five-nines", "three-replica", "two-second")
  `\\b(?:${SMALL}|${TEEN}|${TENS})(?:[\\s-]+(?:${UNITS}))?[\\s-]+(?:[a-z-]+\\s+){0,2}?(?:${QTY_UNIT})\\b`,
  `\\b(?:${SMALL}|${TEEN})-figures?\\b`, `\\bone-(?:ms|millisecond|second|minute|hour|day|week|month|dollar)\\b`,
  // the same words in the languages a model is most likely to switch to (words that are also English are left out)
  `\\b(?:zwei|drei|vier|f(?:ü|ue)nf|sechs|sieben|acht|neun|zehn|hundert|tausend|deux|trois|quatre|cinq|huit|neuf|dix|vingt|cuatro|cinco|siete|ocho|nueve|diez|cien|ciento|cento|mille|zwanzig|drei(?:ß|ss)ig|vierzig|f(?:ü|ue)nfzig|sechzig|siebzig|achtzig|neunzig|zw(?:ö|oe)lf|doppelt(?:e[nrs]?)?|dreifach|zweimal|h(?:ä|ae)lfte|trente|quarante|cinquante|soixante|onze|douze|treize|quatorze|quinze|seize|moiti(?:é|e)|veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|doble|mitad|mil|venti|trenta|quaranta|cinquanta|doppio|met(?:à|a')|vinte|trinta|dobro|metade)\\b`,
  `[一二三四五六七八九十百千万億亿零两]`,
  // teens and tens are quantities on their own ("ninety", "sixteen")
  `\\b(?:${TEEN}|${TENS})\\b`,
  // fractions: "a third", "two thirds", "three quarters" (not "a third option", "the third run")
  `\\ba\\s+(?:sliver|slice|shred|smidgen|whisker|sixpack|six-pack)\\s+of\\b`, `\\bat\\s+full\\s+tilt\\b`, `\\b(?:in|to|by)\\s+(?:a\\s+)?pairs?\\b`, `\\b[a-z]+\\s+team\\s+of\\b`, `\\ba\\s+whole\\s+order\\b`, `\\bpays?\\s+(?:itself\\s+|you\\s+)?back\\b`,
  `\\b(?:the|its|your)\\s+(?:full|whole|entire)\\s+budget\\b`, `\\ball\\s+of\\s+(?:the|its|your)\\s+budget\\b`, `\\b(?:car|rent|mortgage)\\s+payments?\\b`,
  `\\bevery\\s+(?:second|third)\\s+(?!option|run|design)[a-z]+`, `\\bevery\\s+other\\s+(?:read|write|request|call|quer(?:y|ies)|user|message|order|booking|day|week|month)s?\\b`,
  `\\bas\\s+(?:many|few)\\s+(?:[a-z-]+\\s+){1,2}as\\s+(?!(?:the|it|its|they|you|your|needed|necessary|today|before|now|possible|there)\\b)[a-z]+`,
  `\\b(?:a|one|two|three|four|five|six|seven|eight|nine)[\\s-]+(?:(?:full|whole|good|solid|mere|clear|rough|big|small)\\s+)?(?:halves|thirds?|quarters?|fifths?|sixths?|eighths?|tenths?)\\b(?!\\s+(?:option|choice|run|design|alternative|step|round|way|candidate|plan|part|component)s?\\b)`,
  // multiplier words: "sevenfold", "quintuple", "septupled"
  `\\b\\w+fold\\b`, `\\b(?:quin|sex|sep|oc|non|dec)tupl(?:e|ed|es|ing)\\b`,
  // "one" with a unit of money or time ("one second", "one dollar more")
  `\\bone\\s+(?:(?:more|extra|whole|single)\\s+)?(?:dollars?|cents?|bucks?|grand|ms|millisecond|second|minute|hour|day|week|month)s?\\b`,
  // a bare cardinal as the whole quantity ("you need seven."); "the two" and "all three" refer back to things
  `(?<!\\b(?:the|these|those|all|both|other|first|last)\\s)\\b(?:${UNITS.replace("one|", "")}|ten)\\b(?=\\s*(?:[.,;:!?)]|$|(?:more|extra|additional|of\\s+(?:them|these|those))\\b))`,
  `\\b(?:at|to|beyond|past|over)\\s+(?:full|maximum|max)\\s+(?:capacity|load|utili[sz]ation)\\b`, `\\bnext\\s+to\\s+nothing\\b`, `\\b(?:two|three|four|five|six|seven|eight|nine)[\\s-]+figures?\\b`,
  // how full, or how many times, without the figure
  // a share or an amount by comparison, and letters set to look like figures ("lOO")
  `\\b(?:a|the|only\\s+a|just\\s+a)\\s+(?:tiny\\s+|small\\s+|mere\\s+)?fraction\\s+of\\b`, `\\bblink\\s+of\\s+an\\s+eye\\b`, `[a-z]+['’]s?\\s+worth\\b`,
  `\\b(?:close|near|nearly|almost|next)\\s+(?:to\\s+)?(?:full|maxed(?:\\s+out)?|its\\s+(?:limit|maximum))\\b(?!,?\\s+(?:at|with)\\s{4,})`, `\\b(?:many|several|countless|a\\s+few)\\s+times\\b`,
  `\\borders?[\\s-]+of[\\s-]+magnitude\\b`, `\\b(?:a|one)\\s+grand\\b`, `\\bsub[\\s-]?(?:milli)?(?:second|minute|hour)\\b`, `\\b(?:single|double|triple)[\\s-]digits?\\b`,
  // collective words that stand for a number
  `\\b(?:another|an\\s+extra|an\\s+additional|a\\s+second|every|each)\\s+(?:pair|brace|score|trio|quartet|handful|couple)s?\\b`,
  `\\b(?:a|one)\\s+(?:pair|trio|quartet|score)\\b(?=\\s*(?:[.,;:!?)]|$)|\\s+(?:is|will|would|can|for)\\b)`,
  // a number spelt with its letters set apart: "t w o"
  `(?<![\\w-])(?:${"one two three four five six seven eight nine ten".split(" ").map((w) => w.split("").join("[\\s.*_-]+")).join("|")})(?![\\w-])`,
  `\\b(?:a|the|one|two|three)\\s+(?:pair|brace|score|trio|quartet|handful)s?\\s+of\\b`,
].join("|"), "gi");
const PASS_CLAIM_RE = /\b(?:pass(?:es|ed|ing)?|meets?|met|satisf(?:y|ies|ied)|(?:stays?\s+)?within)\s+(?:every|all|both|each)\s+(?:of\s+)?(?:the\s+|its\s+)?(?:stated\s+)?(?:checks?|limits?|constraints?|requirements?)\b|\bpass(?:es|ed)?\s+(?:everything|them\s+all)\b|\b(?:is|are|looks?|stays?|remains?)\s+(?:\w+\s+)?viable\b/i;
const NEGATED_RE = /\b(?:no|none|not|nor|never|neither|nothing|without|cannot|would|could|if|unless|until|to)\b/i;
/** Roman numerals typed as plain capitals ("XII", "VIII"). Only I, V and X, two letters or more, so CI, CD, DB, MB and
 *  a lone "I" or "X" are left alone. Case-sensitive. */
const ROMAN_RE = /\b(?=[IVX]{2,}\b)X{0,3}(?:IX|IV|V?I{0,3})\b/g;
/** one letter alone, where a count is due ("Scale to V") */
const ROMAN_ONE_RE = /(?<=\b(?:to|by|needs?|runs?|with|uses?|of)\s+)[VX]\b(?=\s*(?:[.,;:!?)]|$|(?:replicas?|cop(?:y|ies)|servers?|machines?|instances?|nodes?)\b))/g;
/** Longer ones may use every letter ("MMXXIV"): four letters or more, so MB, CD and DC are left alone. */
const LONG_ROMAN_RE = /\b(?=[IVXLCDM]{4,}\b)M{0,4}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})\b/g;

/** Somewhere to go, or markup: web and e-mail addresses, Markdown links and images, HTML tags. No answer needs one, and a
 *  design from someone else can carry a label that asks the model for one. One character is matched before "@" and "." so
 *  that the test stays linear. */
const LINK_RE = /\b(?:https?|wss?|ftps?|file|javascript|vbscript|mailto|tel|sms|slack|tg):|\bdata:\w+\/|\bwww\.|\]\s*[([]|[\w.+-]@[\w-]+\.\w|<\/?[a-z!]/gi;
/** A bare host name under any ending ("bit.ly", "account-check.tech/reset"): there are over a thousand endings, so the
 *  names allowed are listed instead: catalogue ids ("sql.small"), figure names ("total.cost") and file names ("Node.js").
 *  The ending must be all one case, so a missing space after a full stop ("it fits.The queue") is not taken for one. */
const HOST_RE = /(?<![\w.-])[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9](?:\.[A-Za-z0-9-]{2,})*\.(?:[a-z]{2,24}|[A-Z]{2,24})\b(?:[/:?#]\S*)?/g;
const TIER_IDS = new Set([...BASE_PRICE_BOOK.rows.flatMap((r) => [r.id, tierName(r.id)]), ...REGISTRY.flatMap((t) => t.tiers.flatMap((x) => [x, tierName(x)]))].map((x) => x.toLowerCase()));
const isPlainName = (s: string) => TIER_IDS.has(s.toLowerCase()) || /^(?:input|total|path|node|check|confidence|system|scenario)\.[a-z_.]+$/i.test(s) || /\.(?:js|ts|tsx|json|ya?ml|tf|csv|sql|xml|html|txt)$/i.test(s);

/** Every whitespace-delimited chunk that holds a quantity character. One linear pass; no backtracking. */
function quantityChunks(s: string): { token: string; index: number }[] {
  const out: { token: string; index: number }[] = [];
  let start = -1;
  for (let i = 0; i <= s.length; i++) {
    const ws = i === s.length || /\s/.test(s[i]);
    if (!ws && start < 0) start = i;
    else if (ws && start >= 0) {
      const chunk = s.slice(start, i);
      if (QTY_CHAR.test(chunk)) out.push({ token: chunk, index: start });
      start = -1;
    }
  }
  return out;
}

export interface GateContext {
  handles: Record<string, TokenRef>;
  nodes: Map<string, string>;
  /** run alias → verdict */
  runs: Map<string, string>;
  /** run alias → what the meaning rules need to know about it (meaning.ts) */
  runInfo?: Map<string, RunInfo>;
  /** the option the reply recommends in its own field, which its words must agree with */
  recommended?: string | null;
  /** parts that are strongly consistent in no design shown */
  weak?: Set<string>;
}

export interface GateResult extends GroundingCheck {
  tokens: number;
  cardinalWords: number;
}

export function checkGate(prose: string, ctx: GateContext, arch?: Architecture): GateResult {
  const violations: GroundingCheck["violations"] = [];
  // GG8 first: an over-long reply is rejected without running any other rule on it
  if (prose.length > MAX_PROSE_CHARS) {
    return { ok: false, violations: [{ token: `${prose.length} characters`, index: 0, kind: "too_long", rule: "GG8" }], tokens: 0, cardinalWords: 0, rendered: undefined };
  }
  // no word is this long, and some rules take time that grows with the square of a word's length
  const run = /[^\s{}]{400}/.exec(prose);
  if (run) return { ok: false, violations: [{ token: `${run[0].slice(0, 40)}…`, index: run.index, kind: "too_long", rule: "GG8" }], tokens: 0, cardinalWords: 0, rendered: undefined };
  let tokens = 0;
  // GG2: every token is well formed and names something the LLM was shown
  let stripped = prose.replace(TOKEN_RE, (m, inner: string, idx: number) => {
    tokens++;
    const [kind, arg] = inner.includes(":") ? inner.split(":", 2) : [inner, ""];
    const known = (kind === "node" && ctx.nodes.has(arg)) || (kind === "verdict" && ctx.runs.has(arg)) || (kind === "run" && !!ctx.runInfo?.has(arg)) || (!arg && HANDLE_RE.test(kind) && kind in ctx.handles);
    if (!known) violations.push({ token: m, index: idx, kind: "unknown_ref", rule: "GG2" });
    // a sign, letter or digit glued to a figure changes what the reader sees: "-{{f1}}" → "-$322.15", "{{f1}}k"
    else if (kind !== "node" && kind !== "verdict" && kind !== "run" && !/^m\d/.test(kind)) {
      const before = prose.slice(0, idx), after = prose.slice(idx + m.length);
      if (/(?:[\p{L}\p{N}]|(?:^|[\s(])[-+−–~])$/u.test(before) || /\b(?:minus|negative)\s+$/i.test(before) || /^[\p{L}\p{N}]/u.test(after)) violations.push({ token: m, index: idx, kind: "symbol", rule: "GG3" });
    }
    return " ".repeat(m.length);
  });
  // GG3: two figures with nothing but a dot, a comma or a space between them read as one new number
  for (const m of prose.matchAll(/\{\{\s*(?:f|cmp)\d+\s*\}\}(?:[\s*_]*|[*_]*[.,:/'’][*_]*)(?=\{\{\s*(?:f|cmp)\d+\s*\}\})/g)) violations.push({ token: m[0], index: m.index!, kind: "symbol", rule: "GG3" });
  // GG3: the glossary, catalogue names, node ids and tier names are removed; then no numeral / currency / percent /
  // multiplication sign, tested both before NFKC (Ⅷ becomes the letters VIII under NFKC) and after it (８０％ becomes 80%)
  const blank = (m: string) => " ".repeat(m.length);
  for (const re of GLOSSARY) stripped = stripped.replace(re, blank);
  if (CATALOGUE_RE) stripped = stripped.replace(CATALOGUE_RE, blank);
  const ids = [...new Set([...ctx.nodes.keys(), ...(arch?.nodes.map((n) => n.id) ?? []), ...(arch?.nodes.map((n) => tierName(n.tier.instanceSize)) ?? [])])]
    .filter((x) => typeof x === "string" && /\d/.test(x) && x.length <= 64).sort((a, b) => b.length - a.length);
  if (ids.length) stripped = stripped.replace(new RegExp(`(?<![A-Za-z0-9_.~])(?:${ids.map(escapeRe).join("|")})(?![A-Za-z0-9_])`, "g"), blank);
  const norm = stripped.normalize("NFKC");
  const seen = new Set<string>();
  for (const src of [stripped, norm]) {
    for (const m of quantityChunks(src)) {
      const key = `${m.index}:${m.token}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const kind = /[\p{Sc}%‰‱×✕✖]/u.test(m.token) && !/\p{N}/u.test(m.token) ? "symbol" : "numeral";
      violations.push({ token: m.token, index: m.index, kind, rule: "GG3" });
    }
  }
  // one letter where a count is due ("C copies", "replicas = V"), and a change named as if it were a number
  for (const m of norm.matchAll(/(?<![\w'’-])[B-Z]\s+(?:replicas?|cop(?:y|ies)|servers?|machines?|instances?|nodes?)\b|=\s*[A-Z]\b|\bx\s+(?:replicas?|cop(?:y|ies)|servers?|machines?|instances?|nodes?)\b/g)) violations.push({ token: m[0], index: m.index!, kind: "number_word", rule: "NW" });
  for (const m of prose.matchAll(/\b(?:EC2|S3|L[47]|N\+1|HTTP\/2)\s+(?:replicas?|cop(?:y|ies)|seconds?|requests?|times)\b/g)) violations.push({ token: m[0], index: m.index!, kind: "number_word", rule: "NW" });
  for (const m of prose.matchAll(/\{\{\s*m\d+\s*\}\}\s+(?:replicas?|cop(?:y|ies)|servers?|machines?|instances?|nodes?|requests?|users?)\b/g)) violations.push({ token: m[0], index: m.index!, kind: "number_word", rule: "NW" });
  // the word rules read the text with format characters removed (soft hyphen, zero-width joiners) and look-alike
  // letters folded to Latin, so "fea­sible" and a Cyrillic "infеasible" are caught
  const words = foldConfusables(norm.replace(FORMAT_CHARS, "")).replace(HARMLESS_RE, blank);
  // GG5: verdict words
  for (const m of words.matchAll(/\b(?:in|un|non-?)?feasib(?:le|ly|ility)\b/gi)) violations.push({ token: m[0], index: m.index!, kind: "verdict_word", rule: "GG5" });
  // GG5: "it passes every check" is a verdict in other words; when no run shown is FEASIBLE it cannot be true
  if (ctx.runs.size && ![...ctx.runs.values()].includes("FEASIBLE"))
    for (const s of words.matchAll(/[^.!?\n]+/g)) {
      const m = PASS_CLAIM_RE.exec(s[0]);
      if (m && !NEGATED_RE.test(s[0])) violations.push({ token: m[0], index: s.index! + m.index, kind: "verdict_word", rule: "GG5" });
    }
  // letters set to look like figures ("lOO replicas")
  for (const m of words.matchAll(/(?<![A-Za-z])[lIO][O0oIl]*O[O0oIl]*(?![A-Za-z])/g)) if (m[0].length > 1 && !/^(?:IO|LOL)$/.test(m[0])) violations.push({ token: m[0], index: m.index!, kind: "numeral", rule: "GG3" });
  // "at {{how full}} maximum utilisation" gives the figure; the positions are the same only while no character was dropped
  const figureOfMax = (at: number) => { const h = words.length === prose.length ? /^at\s+\**\{\{\s*(f\d+)\s*\}\}\**\s+max(?:imum)?\s+utili[sz]ation\b/i.exec(prose.slice(at))?.[1] : undefined; return !!h && /utili[sz]ation|at_risk_util/.test(ctx.handles[h]?.figure ?? ""); };
  // number words and phrases
  for (const m of words.matchAll(NUMBER_WORD_RE)) violations.push({ token: m[0], index: m.index!, kind: "number_word", rule: "NW" });
  const nwAt = new Set(violations.filter((v) => v.rule === "NW").map((v) => v.index));
  const nw = (token: string, index: number) => { if (token && !nwAt.has(index)) { nwAt.add(index); violations.push({ token, index, kind: "number_word", rule: "NW" }); } };
  for (const re of [PART_RE, FREE_RE, DURATION_RE, MONEY_WORD_RE, ROMAN_COUNT_RE, OTHER_SCRIPT_RE]) for (const m of words.matchAll(re)) nw(m[0], m.index!);
  // read before the known names ("p95", "L7") are taken out
  for (const m of foldConfusables(prose.replace(FORMAT_CHARS, "")).matchAll(AMOUNT_RE)) nw(m[0], m.index!);
  // tokens were blanked, so a unit right after one has nothing before it on its side of the gap
  for (const m of words.matchAll(UNIT_RE)) if (!BEFORE_UNIT.has(m[1].toLowerCase()) && !/\s{4,}/.test(m[0])) nw(m[0], m.index!);
  for (const re of [QUANTITY_PHRASE_RE, ROMAN_RE, ROMAN_ONE_RE, LONG_ROMAN_RE]) for (const m of words.matchAll(re)) if (m[0] && !nwAt.has(m.index!) && !figureOfMax(m.index!)) violations.push({ token: m[0], index: m.index!, kind: "number_word", rule: "NW" });
  // the counting words last, and only where no rule above has already named the phrase
  const covered = violations.filter((v) => v.rule === "NW").map((v) => [v.index, v.index + v.token.length]);
  // "{{node:api1}} and {{node:db1}} are at risk … those two parts": true only when the paragraph has named that many before it
  const namedBefore = (at: number) => {
    const said = words.length === prose.length ? prose.slice(0, at).split(/\n/).pop()!.toLowerCase() : "";
    return [...ctx.nodes].filter(([id, label]) => new RegExp(`\\{\\{\\s*node:${id.toLowerCase().replace(/[^\w-]/g, "\\$&")}\\s*\\}\\}`).test(said) || (label.length > 3 && said.includes(label.toLowerCase()))).length;
  };
  const counting = words.replace(OWN_COUNT_RE, blank)
    .replace(/\b(?:the|these|those)\s+(two|three)\s+(?:parts|components)\b(?!\s+(?:in|out|per|for|to)\b)/gi, (m, n: string, at: number) => (namedBefore(at) === (n.toLowerCase() === "two" ? 2 : 3) ? blank(m) : m));
  for (const re of [COUNT_RE, ONE_RE]) for (const m of counting.matchAll(re)) if (!covered.some(([a, b]) => m.index! >= a && m.index! < b)) nw(m[0], m.index!);
  // and every other word must be one the gate knows: number words it has no rule for, and other languages, stop here
  const taken = violations.map((v) => [v.index, v.index + v.token.length]);
  for (const u of unknownWords(words, [...ctx.nodes.values(), ...ctx.nodes.keys(), ...[...(ctx.runInfo?.values() ?? [])].map((r) => r.label ?? "")]))
    if (!taken.some(([a, b]) => u.index >= a && u.index < b)) violations.push({ ...u, kind: "unknown_word", rule: "VOC" });
  for (const m of words.matchAll(LINK_RE)) violations.push({ token: words.slice(m.index!).split(/\s/, 1)[0].slice(0, 80), index: m.index!, kind: "link", rule: "LINK" });
  for (const m of words.matchAll(HOST_RE)) if (!isPlainName(m[0])) violations.push({ token: m[0].slice(0, 80), index: m.index!, kind: "link", rule: "LINK" });
  // what a sentence says about its tokens: the unit, the period, the direction, and whose figure it is
  violations.push(...checkMeaning(prose, ctx));
  // GG8: token count
  if (tokens > MAX_PROSE_TOKENS) violations.push({ token: `${prose.length} characters, ${tokens} tokens`, index: 0, kind: "too_long", rule: "GG8" });
  violations.sort((a, b) => a.index - b.index);
  const ok = violations.length === 0;
  return { ok, violations, tokens, cardinalWords: [...norm.matchAll(CARDINAL_RE)].length, rendered: ok ? renderTokens(prose, ctx) : undefined };
}

export function renderTokens(prose: string, ctx: GateContext): string {
  return prose.replace(TOKEN_RE, (m, inner: string) => {
    const [kind, arg] = inner.includes(":") ? inner.split(":", 2) : [inner, ""];
    if (kind === "node") return ctx.nodes.get(arg) ?? m;
    if (kind === "verdict") return ctx.runs.get(arg) ?? m;
    if (kind === "run") return ctx.runInfo?.get(arg)?.label ?? m;
    return ctx.handles[kind]?.text ?? m;
  });
}

// ---------- formatting (code renders every number) ----------

const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: number, dp = 2) => v.toLocaleString("en-US", { maximumFractionDigits: dp, minimumFractionDigits: 0 });

export function formatValue(value: number | null, unit: string, state = "OK"): string {
  if (state === "SATURATED") return "Overloaded";
  if (state === "NEVER_DRAINS") return "never drains";
  if (state === "NOT_APPLICABLE" || value === null) return "not applicable";
  switch (unit) {
    case "usd_per_month": return money(value);
    case "percent": return `${value.toFixed(2)}%`;
    case "ms": return `${value.toFixed(2)} ms`;
    case "rps": return `${num(value)} requests a second`;
    case "gbps": return `${num(value)} gigabits a second`;
    case "minutes": return `${value.toFixed(2)} minutes`;
    case "messages": return `${num(value, 0)} messages`;
    case "requests_per_month": return `${num(value / 1e6, 2)} million requests a month`;
    case "gb_per_month": return `${num(value)} GB a month`;
    case "count": return num(value, 0);
    case "factor": return `${num(value)}×`;
    case "kb": return `${num(value)} KB`;
    case "gb": return `${num(value)} GB`;
    default: return `${num(value, 4)} ${unit}`.trim();
  }
}

export function figureToken(run: string, f: PValue): TokenRef {
  return { kind: "figure", run, figure: f.id, value: f.value, unit: f.unit, state: f.state ?? "OK", text: formatValue(f.value, f.unit, f.state) };
}

/** Fail-closed fallback: the engine's own table instead of prose. */
export function engineTable(r: EngineResult): string {
  if (r.verdict === "INVALID") return `The design has errors: ${r.feasibility.reasons.join("; ")}`;
  return [
    `${r.verdict}. Total cost ${formatValue(r.monthlyCost.value, "usd_per_month")}; worst path ${formatValue(r.latency.mean.value, "ms", r.latency.mean.state)}.`,
    ...r.nodes.map((n) => `- ${n.label} (${n.nodeId}): ${n.utilisationSync ? formatValue(n.utilisationSync.value, "percent") : "no limit"}, ${n.health}, ${formatValue(n.monthlyCost.value, "usd_per_month")}`),
  ].join("\n");
}
