// More of the gate's meaning rules (meaning.ts): what a sentence says about the design itself. Which checks it passes,
// which parts it has, what it survives, and what nobody can promise. Patterns for the usual wordings, no more.
import { getType } from "@systemcraft/knowledge";
import type { TokenRef } from "@systemcraft/shared";
import type { RunInfo } from "./meaning";
import type { OptionTools } from "./meaning-options";

/** what stands before a claim and leaves it open ("it would"), or turns it round ("no option") */
const OPEN = /\b(?:would|could|might|may|should|if|unless|until|once|without|after|when|whether)\b/i;
const TURNED_ROUND = /\b(?:no|not|none|neither|nor|never|nothing|cannot)\b|n['’]t\b/i;
const LIMITS = String.raw`(?:(?:the|its|your|any|all|every|some|one|several)\s+(?:of\s+(?:its|the)\s+)?)?(?:stated\s+|monthly\s+)?(budget|(?:latency|response[\s-]time)\s+limit|checks?)\b`;
const WHOLE = String.raw`(?:design|system|layout|setup|architecture|it)\**`;
const LOAD = String.raw`(?:the\s+|this\s+|today['’]s\s+|its\s+)?(?:current\s+|whole\s+|full\s+)?(load|traffic|surge|peak|spike)\b`;

export function checkDesignClaims(prose: string, t: OptionTools): void {
  const { ctx, kinds, ref, add, token: T, partNames } = t, info: [string, RunInfo][] = [...(ctx.runInfo ?? [])], base = ctx.runInfo?.get("base");
  const each = (re: string, bad: (r: TokenRef, m: RegExpMatchArray) => boolean) => { for (const m of prose.matchAll(new RegExp(re, "gi"))) { const r = ref(m.at(-1)!); if (r && bad(r, m)) add(m[0], m.index!); } };
  const sentences = [...prose.matchAll(/[^.!?\n]+/g)].filter((s) => /[a-z]/i.test(s[0]));
  /** the claims of each sentence that nothing before them leaves open or turns round */
  const claims = (re: string, bad: (m: RegExpMatchArray, sentence: string) => boolean, both = true) => {
    // one pattern for every sentence: matchAll would build it again for each
    const pattern = new RegExp(re, "gi");
    for (const s of sentences) for (let m = pattern.exec(s[0]); m; m = pattern.exec(s[0])) {
      if (m[0] === "") pattern.lastIndex++;
      const before = s[0].slice(0, m.index).split(/[;:]|,\s+(?:and|but|so)\s+/).pop()!;
      if (!OPEN.test(before) && !(both && TURNED_ROUND.test(before)) && bad(m, s[0])) add(m[0], s.index! + m.index!);
    }
  };
  const money = (r: TokenRef) => r.unit === "usd_per_month", fill = (r: TokenRef) => /utili[sz]ation|at_risk_util/.test(r.figure ?? "");

  // ---- what a figure is said to be ----
  each(String.raw`\b(?:under|below|over|above|inside|within|(?:lower|less|more|higher|cheaper|dearer)\s+than)\s+(?:the\s+|your\s+|its\s+)?(?:stated\s+|monthly\s+)?budget\s+by\s+\**${T}`, (r) => r.kind === "figure" && money(r) && !/headroom/.test(r.figure ?? ""));
  each(String.raw`\b(?:latency|response\s+times?|(?:worst|slowest)\s+path)\b[^.!?{}]{0,30}\bby\s+\**(?:about\s+|only\s+)?${T}`, money);
  each(String.raw`\b(?:traffic|load|demand|requests?|visitors?|users?)\s+(?:can|could|may|might|would|will)\s+(?:still\s+)?(?:grow|rise|increase|go\s+up)\s+(?:by\s+)?\**(?:another\s+|about\s+)?${T}`, fill);
  each(String.raw`\broom\s+(?:to\s+grow|for\s+growth)\s+(?:by|of|is)\s+\**${T}`, fill);
  for (const m of prose.matchAll(new RegExp(String.raw`${T}\**\s+(?:is|are)\s+(?:its|the|their|what\s+is)\s+(?:still\s+)?(?:remaining|spare|unused|left|free|idle)\b`, "gi"))) if (fill(ref(m[1]) ?? ({} as TokenRef))) add(m[0], m.index!);
  // the mean of the slowest path is no promise for every request
  each(String.raw`\b(?:no|every|each|all|any)\s+(?:single\s+)?(?:requests?|calls?|users?|customers?|visitors?|patients?|reads?|writes?)\b[^.!?{}]{0,40}\b(?:longer\s+than|more\s+than|less\s+than|faster\s+than|under|within|below|at\s+most)\s+\**${T}`, (r) => /^path\.(?:worst|expected)\.latency$/.test(r.figure ?? ""));
  // today's total is where a change starts from, not where it leads
  for (const m of prose.matchAll(new RegExp(String.raw`\b(?:cuts?|lowers?|reduces?|brings?|drops?|takes?|raises?|pushes|lifts?)\s+(?:the\s+|your\s+|its\s+)?(?:monthly\s+)?(?:bill|costs?|total|price|spend(?:ing)?)\s+(?:down\s+|up\s+)?to\s+\**${T}`, "gi"))) { const r = ref(m[1]); if (r?.kind === "figure" && r.run === "base" && r.figure === "total.cost") add(m[0], m.index!); }
  for (const m of prose.matchAll(new RegExp(String.raw`${T}\**\s+(?:a\s+month\s+)?off\s+(?:the|your|its)\s+(?:monthly\s+)?(?:bill|costs?|total|price)\b`, "gi"))) { const r = ref(m[1]); if (r && money(r) && (r.kind === "figure" ? !/headroom/.test(r.figure ?? "") : typeof r.value === "number" && r.value > 0)) add(m[0], m.index!); }
  // a number by its name or as an operation
  for (const m of prose.matchAll(/\bpi\s+times\b|\b(?:square|cube)\s+(?:root|of)\b|\bthou\b|\bthe\s+same\s+again\b/gi)) add(m[0], m.index!);

  // ---- what nobody has proved ----
  claims(String.raw`\bas\s+(?:low|cheap|small|fast)\s+as\s+(?:it|they|this)\s+(?:can|could)\s+(?:possibly\s+)?(?:go|get|be)\b|\b(?:cheapest|lowest|fastest)\s+(?:possible|conceivable)\b`, () => true);
  claims(String.raw`\bcannot\s+(?:get|be|go|be\s+made)\s+(?:any\s+)?(?:cheaper|lower)\b`, () => true);
  claims(String.raw`\b(?:room\s+for|handles?|cop(?:es?|ing)\s+with|carr(?:y|ies)|absorbs?|survives?|withstands?|takes?)\s+(?:any\s+(?:surge|spike|peak|load|amount\s+of\s+(?:traffic|load))|a(?:n)?\s+[a-z]+\s+of\s+any\s+size)\b`, () => true);

  // ---- the verdict and the checks ----
  for (const m of prose.matchAll(/\b(?:not|no\s+longer|never|hardly)\s+(?:yet\s+|quite\s+|really\s+)?\**\{\{\s*verdict:|\b(?:is|was|does)n['’]t\s+\**\{\{\s*verdict:/gi)) add(m[0].replace(/\{\{.*/, "{{verdict}}"), m.index!);
  if (!info.length) return;
  const failed = (id: string, rs: [string, RunInfo][]) => rs.some(([, r]) => (id === "any" ? r.failed.length > 0 : r.failed.includes(id)));
  // today's design is judged on its own run; "the current design at the grown traffic" is another run
  const about = (s: string) => (base && /\b(?:current|existing|present|today['’]s)\s+(?:design|system|layout|setup)\b|\bas\s+it\s+(?:stands|is)\b/i.test(s) && !/\b(?:at|under|with|for|in|during)\s+(?:the\s+|a\s+|an\s+|that\s+|this\s+)?(?:(?:[\w×]+|\{\{[^{}]*\}\})[\s-]+)?(?:traffic|load|surge|peak|spike|growth)\b/i.test(s) ? info.filter(([a]) => a === "base") : info);
  const limit = (word: string) => (/budget/i.test(word) ? "budget" : /check/i.test(word) ? "any" : "latency");
  claims(String.raw`\b(?:fails?|misses?|breaks?|exceeds?|violates?|goes\s+over|is\s+(?:well\s+|far\s+|already\s+)?over|(?:does\s+not|doesn['’]t)\s+(?:pass|meet|keep(?:\s+to)?|fit))\s+${LIMITS}`, (m, s) => !failed(limit(m[1]), about(s)));
  const peak = Math.max(1, ...info.map(([, r]) => r.peak ?? 1)), surging = info.filter(([, r]) => (r.peak ?? 1) >= peak);
  claims(String.raw`\b${WHOLE}\s+(?:cannot|can\s+not|can['’]t|does\s+not|doesn['’]t|is\s+unable\s+to|fails\s+to)\s+(?:handle|carry|cope\s+with|take|serve|absorb|survive)\s+${LOAD}`, (m, s) => (!/surge|peak|spike/i.test(m[1]) || peak > 1) && !failed("capacity", about(s)));
  // "survives the loss of any machine"
  claims(String.raw`\b(?:survives?|withstands?|tolerates?|cop(?:es?|ing)\s+with|(?:keeps?|goes)\s+(?:on\s+)?(?:working|running|going|on)\s+(?:after|through|despite))\s+(?:the\s+)?(?:loss|failure|losing)\s+(?:of\s+)?(?:any|every|each)\b`, (_m, s) => about(s).every(([, r]) => r.resilient === false));
  // data that is always the newest, in a design that answers from a cache
  const cached = (r: RunInfo) => !!r.types?.some((x) => getType(x)?.trait === "read_absorber"), others = info.filter(([a]) => a !== "base");
  if ((others.length ? others : info).every(([, r]) => cached(r))) claims(String.raw`\balways\s+(?:reads?|sees?|gets?|shows?|receives?)\s+(?:the\s+)?(?:latest|newest|current|fresh|up[\s-]to[\s-]date)\b|\breads\s+(?:always\s+)?(?:stay|remain)\s+(?:current|fresh|up[\s-]to[\s-]date)\b`, () => true);

  // ---- the parts ----
  const has = (type: string) => info.filter(([, r]) => r.types?.includes(type)).length, known = info.every(([, r]) => r.types);
  if (known) for (const [type, words] of kinds) {
    const W = String.raw`(?<![\w-])(?:${words})\w*(?:\s+(?:store|database|part|layer))?\**`;
    if (has(type) === info.length) {
      claims(String.raw`\b(?:${WHOLE}|there|you|we)\s+(?:has|have|is|uses?|contains?|runs?)\s+(?:currently\s+)?(?:no|without\s+an?y?)\s+${W}(?=\s*(?:$|[.,;:]|at\s+all\b|today\b|yet\b|and\b))`, () => true);
      claims(String.raw`\b(?:the|its|your)\s+${W}\s+(?:is|are|has\s+been)\s+(?:gone|removed|taken\s+out|dropped)\b`, () => true);
    } else if (!has(type)) claims(String.raw`\b(?:the|its|your)\s+${W}\s+(?=(?:in\s+front\s+of|ahead\s+of|behind|between|beside|is|has|holds?|takes?|answers?|absorbs?|smooths?|keeps?)\b)`, (m, s) => {
      // named earlier, or by a change that would add it: then it is the part of a proposal
      const at = prose.indexOf(s) + m.index!;
      return !new RegExp(W, "i").test(prose.slice(0, at)) && !/\{\{\s*m\d+\s*\}\}|\b(?:would|could|might|may|if|add\w*|insert\w*|swap\w*|mov\w+|new|propos\w+|instead)\b/i.test(s);
    });
    // an option that passes, called impossible
    const passing = surging.filter(([a]) => ctx.runs.get(a) === "FEASIBLE");
    if (passing.some(([, r]) => r.types!.includes(type))) claims(String.raw`${W}(?:\s+(?:option|design|version))?\s+(?:cannot|can\s+not|can['’]t)\s+(?:be\s+(?:sized|resized)|carry|handle|cope|take|survive|pass|meet|serve)\b`, () => true);
    if (passing.some(([, r]) => !r.types!.includes(type))) claims(String.raw`\bonly\s+(?:the\s+)?${W}(?:\s+(?:option|design|version))?\s+(?:can|could|is\s+able\s+to|carries|handles|survives|copes)\b`, () => true);
  }
  for (const m of prose.matchAll(/\s+(?:is|stays|becomes)\s+(?:(?:an?|the|only|just)\s+)*([^.!?;:\n{}]{3,60})/gi)) {
    const before = prose.slice(0, m.index).replace(/\*+$/, ""), id = /\{\{\s*node:([^{}\s]+)\s*\}\}$/.exec(before)?.[1] ?? [...partNames].find(([, l]) => before.toLowerCase().endsWith(l))?.[0];
    const types = id ? [...new Set(info.map(([, r]) => r.kinds?.get(id)).filter((x): x is string => !!x))] : [];
    if (types.length !== 1) continue;
    const own = kinds.find(([k]) => k === types[0])?.[1], starts = (words: string) => new RegExp(`^(?:[a-z]+\\s+)?(?<![\\w-])(?:${words})`, "i").test(m[1]);
    if (own && /\b(?:an?|the)\s/i.test(m[0].slice(0, -m[1].length)) && !starts(own) && kinds.some(([k, words]) => k !== types[0] && starts(words))) add(m[0], m.index!);
    if (getType(types[0])?.attributes.consistency === "strong" && /^(?:eventually\s+consistent|not\s+strongly\s+consistent)\b/i.test(m[1])) add(m[0], m.index!);
  }
}
