// The rules a requirement states in words ("must never be double-sold", "keep PostgreSQL", "no Kafka", "a team of two"),
// read by code for the Architect. A sentence that names a part is about that part; one that names none is about every
// part the rule could decide something for. Only the usual wordings are read, and what was read is always shown.
import type { Architecture, QualConstraint } from "@systemcraft/shared";
import { getType, PART_WORDS, ROLE_WORDS } from "@systemcraft/knowledge";
import { breaksConstraint, CONSTRAINT_WORDS, violates } from "./constraints";
import { listMutations } from "./mutations";
import { needsConsistency, refusedParts } from "./wording";

export interface ReadRules { constraints: (QualConstraint & { quote: string })[];
  /** component types that must not be added */
  refuse: string[];
  /** component types the design must not have at all, one that is there already included */
  absent: string[];
  /** only sizes may change */
  resizeOnly: boolean;
  /** sentences that sound like a rule and were not read as one */
  unread: string[] }

const KEEP = /\b(?:keep(?:ing)?(?!\s+[a-z]+ing\b)|stay(?:ing)?\s+(?:on|with)|stick(?:ing)?\s+(?:to|with)|preserv(?:e|ing)|retain(?:ing)?|must\s+(?:stay|remain|use|run\s+on)|(?:do\s+not|don['’]?t|never|must\s+not|cannot|can['’]?t)\s+(?:replace|change|swap|touch|remove|migrate|move\s+(?:off|away\s+from)|get\s+rid\s+of|drop|take\s+out))\b/i;
/** "The seat ledger must not be replaced": what is kept is named before the verb */
const KEPT_BEFORE = /\b(?:must|may|should|can|shall)(?:\s*not|n['’]t)\s+be\s+(?:replaced|changed|swapped|touched|removed|migrated|moved)\b|\b(?:must|has\s+to|have\s+to|needs?\s+to|should|will|shall)\s+(?:stay|remain|be\s+kept)\b|\bstays?(?=\s*(?:$|[.,;:!?)]|\b(?:as|where|in\s+place|put|because|since|and)\b))|\b(?:is|are)\s+(?:here\s+)?to\s+stay\b/i;
/** "Leave the API gateway alone", "leave the cache as it is" */
const LEAVE = /\bleav(?:e|ing)\b([^.;!?]{1,60}?)\b(?:alone|as\s+(?:is|it\s+is|they\s+are)|in\s+place|untouched|unchanged|where\s+(?:it\s+is|they\s+are))\b/i;
const RESIZE_ONLY = /\b(?:(?:do\s+not|don['’]?t|without|never|no)\s+(?:add(?:ing)?|introduc(?:e|ing)|bring(?:ing)?\s+in)?\s*(?:any\s+)?(?:new|extra|more|additional|other)\s+(?:components?|parts?|services?|pieces)|only\s+(?:resiz\w+|chang\w+\s+(?:the\s+)?sizes?)|resiz\w+\s+only|(?:do\s+not|don['’]?t|without|never)\s+(?:restructur\w+|chang\w+\s+the\s+(?:layout|structure|architecture|topology|parts))|keep\s+(?:all\s+)?(?:the\s+|our\s+|my\s+)?(?:(?:current|existing|same)\s+(?:parts|components|layout|structure|architecture|topology)))\b/i;
/** a sentence that lays something down */
const RULE_LIKE = /\b(?:must|never|cannot|can['’]?t|do\s+not|don['’]?t|has\s+to|have\s+to|required?|forbidden|not\s+allowed|only\s+(?:use|allow)|avoid|no\s+[a-z-]{3,})\b/i;
const RULES: { kind: QualConstraint["kind"]; re: RegExp }[] = [
  { kind: "avoid_cold_start", re: /\b(?:no|without|avoid\w*|never|cannot\s+(?:have|accept)|can['’]?t\s+(?:have|accept))\s+(?:any\s+)?cold[\s-]starts?\b|\balways\s+warm\b/i },
  { kind: "avoid_high_lock_in", re: /\b(?:no|without|avoid\w*|minimi[sz]e|limit|low|less)\s+(?:any\s+|strong\s+)?(?:vendor\s+|cloud\s+)?lock[\s-]?in\b|\bcloud[\s-]agnostic\b|\bvendor[\s-]neutral\b|\bportable\b/i },
  { kind: "limit_ops_effort", re: /\b(?:small|tiny|lean|no|one|two|three|four|(?:one|two|three|four|single|[1-4])[\s-]person|part[\s-]time)\s+(?:dedicated\s+)?(?:ops|operations|devops|sre|platform|infrastructure)\b|\b(?:one|two|three|four|[1-4])[\s-](?:person|people|engineer)\s+team\b|\bteam\s+of\s+(?:one|two|three|four|[1-4])\b|\b(?:little|low|minimal|less)\s+(?:work\s+to\s+run|maintenance|operational\s+(?:work|effort)|ops\s+(?:work|effort))\b|\b(?:nobody|no\s*one)\s+to\s+(?:run|operate|maintain)\b/i },
  { kind: "require_sync_response", re: /\b(?:everything|all\s+(?:calls|requests|writes|steps|of\s+it)|(?:every|each)\s+(?:call|request|write|step))\b[^.;!?]{0,20}\bsynchronous(?:ly)?\b|\b(?:answer|respond|confirm|reply|acknowledg)\w*\b[^.;!?]{0,40}\b(?:only\s+(?:once|after|when)|not\s+(?:until|before))\b|\b(?:synchronous(?:ly)?)\b(?=[^.;!?]{0,30}\b(?:response|answer|write|confirm|reply)\w*)|\b(?:confirmed|stored|saved)\s+before\b[^.;!?]{0,30}\b(?:answer|respon|repl)\w*/i },
];

const GENERIC = new Set("database data store service server cache queue main primary the and for with".split(" "));
const stem = (w: string) => w.toLowerCase().replace(/(?:ings?|s)$/, "");

/** The parts a sentence names, by label or id word ("Orders must never …" and the part "Orders DB"). */
function partsIn(a: Architecture, sentence: string): Architecture["nodes"] {
  const said = new Set((sentence.match(/[\p{L}\p{N}_-]+/gu) ?? []).map(stem));
  const words = (n: Architecture["nodes"][number]) => [...new Set((n.label ?? "").split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3 && !GENERIC.has(w.toLowerCase())).map(stem))];
  const heard = (n: Architecture["nodes"][number]) => words(n).filter((w) => said.has(w));
  const whole = a.nodes.filter((n) => words(n).length > 1 && heard(n).length === words(n).length);
  // "the seat ledger" names the part "Seat ledger", and not also "Seat map cache" for the word they share
  return a.nodes.filter((n) => said.has(n.id.toLowerCase()) || (heard(n).length > 0 && (whole.includes(n) || heard(n).some((w) => !whole.some((x) => words(x).includes(w))))));
}

const typesIn = (sentence: string) => PART_WORDS.filter((p) => new RegExp(String.raw`\b(?:${p.re})\b`, "i").test(sentence)).map((p) => p.type);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The parts that a list names, and the items of it that name none: "PostgreSQL, the API gateway and the cache". */
function listed(a: Architecture, list: string): { nodes: Architecture["nodes"]; missed: string[] } {
  const nodes = new Set<Architecture["nodes"][number]>(), missed: string[] = [];
  for (const raw of list.replace(/^\s*(?:on|with|to|in)\s+/i, "").split(/\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or|nor|plus|as\s+well\s+as)\s+|\s*&\s*/i)) {
    // what follows "for" or "in front of" says which one is meant, and is not itself kept
    const [head, ...tail] = raw.split(/\b(?:for|in\s+front\s+of|behind|from|with|that|which|on|in|at|to)\b/i);
    const exact = a.nodes.filter((n) => n.label && new RegExp(`(?<![\\w-])${escape(n.label)}(?![\\w-])`, "i").test(raw));
    if (exact.length) { for (const n of exact) nodes.add(n); continue; }
    const types = typesIn(head), roles = ROLE_WORDS.filter((r) => new RegExp(String.raw`\b(?:${r.re})\b`, "i").test(head));
    const kinds = a.nodes.filter((n) => { const t = getType(n.type); return !!t && (types.length ? types.includes(t.id) : roles.some((r) => r.is(t))); });
    // a kind's own words ("API gateway") are no part's name ("Basket API")
    const bare = PART_WORDS.reduce((x, p) => x.replace(new RegExp(String.raw`\b(?:${p.re})\b`, "gi"), " "), head), named = partsIn(a, bare), both = named.filter((n) => kinds.includes(n));
    const about = tail.length && kinds.length > 1 ? partsIn(a, tail.join(" ")).filter((n) => kinds.includes(n)) : [];
    const found = both.length ? both : types.length || roles.length ? (about.length ? about : kinds.length ? kinds : named) : named;
    for (const n of found) nodes.add(n);
    if (!found.length && /[a-z]{3}/i.test(raw)) missed.push(raw.trim());
  }
  return { nodes: a.nodes.filter((n) => nodes.has(n)), missed };
}
/** where the list of what is kept ends: another statement begins */
const LIST_ENDS = /\bas\s+(?:is|it\s+is|they\s+are)\b|\b(?:when(?:ever)?|once|even|under|below|within)\b|[;:()\u2013\u2014]|\s-\s|\b(?:but|because|since|so\s+that|while|whereas|though|although|if|unless|as\s+(?:it|they|we|our|the)|we|it|they|you|this|these)\b|\b(?:and|or|,)\s+(?:do\s+not|don['’]?t|never|add|remov\w+|replac\w+|drop|us(?:e|ing)|swap|mov\w+|make|avoid|no|keep\w*|leave)\b|,\s*(?=[^,]{0,40}\b(?:may|might|can|could|is|are|will|would|must|should|has|have|need(?:s|ed)?|goes|go)\b(?<!\bas\s+(?:they\s+are|it\s+is)))/i;

export function readRules(a: Architecture, text: string): ReadRules {
  const out: ReadRules["constraints"] = [], refused = refusedParts(text);
  const add = (kind: QualConstraint["kind"], node: string, quote: string) => { if (!out.some((c) => c.kind === kind && c.node === node)) out.push({ kind, node, quote: quote.trim().slice(0, 160) }); };
  const changes = listMutations(a);
  /** the rule decides something about the part: the design breaks it already, or a change that is open to it would */
  const bites = (c: QualConstraint) => violates(a, c) !== null || changes.some((m) => breaksConstraint(a, m, [c]) !== null);
  // "consistency" may be waived in another sentence than the one that asks for it
  const strict = needsConsistency(text), resizeOnly = RESIZE_ONLY.test(text), unread: string[] = [];
  if (resizeOnly) for (const n of a.nodes) add("keep_component", n.id, RESIZE_ONLY.exec(text)![0]);
  for (const s of text.split(/(?<=[.!?;])\s+|\n+/)) {
    const named = partsIn(a, s), had = out.length;
    let read = refusedParts(s).types.length > 0 || RESIZE_ONLY.test(s);
    const about = (kind: QualConstraint["kind"], of: Architecture["nodes"]) => {
      const mine = named.filter((n) => of.includes(n));
      read = true;
      for (const n of mine.length ? mine : of) if (bites({ kind, node: n.id })) add(kind, n.id, s);
    };
    const stores = a.nodes.filter((n) => getType(n.type)?.role === "datastore");
    if (strict && needsConsistency(s)) about("require_strong_consistency", stores.filter((n) => getType(n.type)!.attributes.consistency === "strong"));
    for (const r of RULES) if (r.re.test(s)) about(r.kind, r.kind === "require_sync_response" ? stores : a.nodes);
    const missed: string[] = [];
    const keepAll = (list: string) => {
      const l = listed(a, list);
      for (const n of l.nodes) add("keep_component", n.id, s);
      if (l.nodes.length) read = true;
      // "keep costs low" is no list of parts: what was not found is quoted back only beside something that was, or when it names a kind of part
      missed.push(...l.missed.filter((m) => l.nodes.length || typesIn(m).length));
    };
    // "the cache must not be removed and the gateway must stay": each verb has its own subject before it
    let from = 0;
    for (const m of s.matchAll(new RegExp(KEPT_BEFORE.source, "gi"))) {
      const before = s.slice(from, m.index).replace(/^\s*(?:,|and|but|or)\s+/i, "");
      from = m.index + m[0].length;
      if (!KEEP.test(before) && !LEAVE.test(before)) keepAll(before.split(/[;:]|\b(?:but|because|since|while|so\s+that|if|unless)\b/i).at(-1)!);
    }
    // what is kept is named after the word, up to the next clause: "keep PostgreSQL, but the cache may go"
    for (const m of s.matchAll(new RegExp(KEEP.source, "gi"))) {
      const what = s.slice(m.index + m[0].length), end = LIST_ENDS.exec(what);
      if (!/^must/i.test(m[0]) || !/^\s*(?:$|[.,;:!?]|and\b|as\b|in\s+place)/i.test(what)) keepAll(end ? what.slice(0, end.index) : what);
    }
    const left = LEAVE.exec(s);
    if (left) keepAll(left[1]);
    if (missed.length) unread.push(...missed.map((m) => m.slice(0, 120)));
    if (!read && out.length === had && RULE_LIKE.test(s)) unread.push(s.trim().slice(0, 120));
  }
  return { constraints: out, refuse: refused.types, absent: refused.absent, resizeOnly, unread };
}

/** What was read, in a sentence, or that nothing was. */
export function rulesText(a: Architecture, r: ReadRules): string {
  const name = (id: string) => a.nodes.find((n) => n.id === id)?.label || id;
  const by = new Map<string, string[]>();
  for (const c of r.constraints) by.set(c.kind, [...(by.get(c.kind) ?? []), name(c.node)]);
  const kept = r.resizeOnly ? by.delete("keep_component") : false;
  const said = [...by].map(([k, on]) => (k === "keep_component" ? `keep ${on.join(", ")}` : `${CONSTRAINT_WORDS[k as QualConstraint["kind"]]} for ${on.join(", ")}`));
  if (kept) said.unshift("only the sizes may change");
  if (r.refuse.length) said.push(`no ${r.refuse.map((t) => getType(t)?.label ?? t).join(", no ")}`);
  const missed = r.unread.length ? ` Not read as a rule: ${r.unread.map((s) => `"${s.replace(/[.!?;]+$/, "")}"`).join("; ")}. Add it by hand if it matters.` : "";
  return said.length ? `Read from your requirement: ${said.join("; ")}.${missed}` : missed ? `No rule was read in your requirement.${missed}` : "No rule was read in your requirement, so it changed nothing: add the rule by hand.";
}
