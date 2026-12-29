// The words a requirement or a question uses for parts and for consistency, read by code.
import { NAME_INSIDE, PART_WORDS } from "@systemcraft/knowledge";

// ---- parts a requirement or a question names ----
const REFUSE = String.raw`\b(?:no|without(?:\s+(?:adding|using|having|introducing))?|(?:do\s+not|don['’]?t|never|must\s+not|should\s+not|cannot|can['’]?t|not)\s+(?:want|add|use|need|have|allow|introduce|suggest|propose|recommend|consider|offer|include|bring|choose|pick|show|give|like|move\s+(?:\w+\s+)?to|switch\s+to)(?:\s+(?:me|us))?(?:\s+to\s+(?:add|use|have))?|avoid(?:ing)?|rul(?:e|ing)\s+out|exclud(?:e|ing)|instead\s+of\s+adding|other\s+than|not\s+(?:adding|using|suggesting|proposing))\s+(?:(?:an?|any|another|more|new|extra|the|using|adding)\s+){0,2}`;

/** "Kafka is off the table", "queues are banned", "serverless is not allowed" */
const OUT_AFTER = String.raw`\s+(?:is|are|must\s+be|should\s+be|has\s+been|have\s+been)\s+(?:(?:strictly|simply|completely)\s+)?(?:not\s+(?:an\s+option|allowed|permitted|acceptable|wanted|possible|available|approved|supported)|off\s+the\s+table|out\s+of\s+the\s+question|banned|forbidden|prohibited|ruled\s+out|excluded|disallowed|avoided)\b`;
/** the phrase speaks of putting one in ("without adding a cache"), not of having one ("no cache") */
const PUTS_IN = /\b(?:add(?:ing)?|introduc\w+|another|more|new|extra|suggest\w*|propos\w+|recommend\w*|bring|offer)\b/i;

/** The component types a text rules out ("no cache", "without adding a queue", "avoid DynamoDB"), and the text without
 *  those phrases, so that a part the user refused is never read as one they asked for. `absent` holds the types the
 *  design must not have at all: "no cache" is about a cache already there too, "do not add a cache" is not. */
export function refusedParts(text: string): { types: string[]; absent: string[]; rest: string } {
  const types = new Set<string>(), absent = new Set<string>();
  const all = PART_WORDS.map((p) => p.re).join("|");
  const take = (m: string) => { for (const p of PART_WORDS) if (new RegExp(String.raw`\b(?:${p.re})\b`, "i").test(m)) { types.add(p.type); if (!PUTS_IN.test(m)) absent.add(p.type); } return " ".repeat(m.length); };
  let rest = text.replace(new RegExp(String.raw`\b(?:(?:${all})\s*(?:,|or|and)\s+){0,3}(?:${all})\b${OUT_AFTER}`, "gi"), take);
  // "no serverless functions or a load balancer": the whole list. "And" joins two only at the end of what is ruled out:
  // "no cache and SQS for the jobs" asks for one of them
  const JOIN = String.raw`\s*(?:,(?=[^.;]*\b(?:or|nor)\b)(?:\s*(?:or|nor)\b)?|\b(?:or|nor)\b|/|\band\b(?=\s+(?:an?\s+|any\s+)?(?:${all})\s*(?:[.;!?]|$)))\s*(?:(?:an?|any|the)\s+)?`;
  rest = rest.replace(new RegExp(String.raw`${REFUSE}(?:(?:${all})${JOIN}){0,6}(?:${all})\b(?:\s+(?:is\s+)?(?:allowed|please))?`, "gi"), take);
  // "no SQL" is not "NoSQL", and "no NoSQL" refuses one store, not both
  if (types.has(NAME_INSIDE.outer) && !NAME_INSIDE.own.test(text)) { types.delete(NAME_INSIDE.inner); absent.delete(NAME_INSIDE.inner); }
  return { types: [...types].sort(), absent: [...absent].sort(), rest };
}
/** The component types a text names, leaving out those it refuses. */
export function namedParts(text: string): string[] {
  const { rest } = refusedParts(text);
  return PART_WORDS.filter((p) => new RegExp(String.raw`\b(?:${p.re})\b`, "i").test(rest)).map((p) => p.type);
}
/** The text asks for reads and writes that agree at once: a design that gives that up does not answer it. */
export function needsConsistency(text: string): boolean {
  // "consistency does not matter", "eventual consistency is fine", "stale reads are acceptable"
  const waived = /\beventual(?:ly)?\s+consisten\w*(?![^.?!]{0,25}\b(?:not|never|cannot|un\w+)\b)|\b(?:stale|old|inconsisten\w*)\b[^.?!]{0,30}\b(?:fine|ok(?:ay)?|acceptable|tolerable)\b|\b(?:no|not|n['’]t|without)\s+(?:\w+\s+)?(?:need(?:ing|ed)?|requir\w+|car(?:e|ing)|mind\w*|worr\w+)\b[^.?!]{0,30}\bconsisten|\bconsisten\w*\b[^.?!]{0,20}\b(?:not|n['’]t)\s+(?:matter|needed|required|important|critical)|\b(?:no|without)\s+(?:strong\s+|strict\s+)?consisten/i;
  const asked = /\bconsisten(?:t|cy)\b|\bstale\b|\bdouble[\s-]?(?:sold|sell\w*|book\w*|spen[dt]\w*|charg\w*)|\bover-?(?:s(?:ell\w*|old)|book\w*)\b|\b(?:always|must|never)\b[^.?!]{0,25}\b(?:correct|accurate|exact|up[\s-]to[\s-]date|out[\s-]of[\s-]date|outdated|wrong)\b|\bup[\s-]to[\s-]date\s+after\b|\bread\s+(?:your|their|its|our)\s+(?:own\s+)?writes?\b|\b(?:sold|booked|sell|book|charged?|spent|reserved?)\b[^.?!]{0,30}\btwice\b(?!\s+(?:as|a|an|the|each|every|per|daily|weekly)\b)|\bacid\b|\b(?:see|return|show|get)s?\b[^.?!]{0,20}\b(?:latest|newest|last|most\s+recent)\s+(?:write|value|version|data|state)\b|\b(?:always|must|only|have\s+to|has\s+to|need(?:s|ed)?\s+to)\b[^.?!]{0,25}\b(?:see|read|get|show|return|have)s?\b[^.?!]{0,15}\b(?:latest|newest|current|most\s+recent|freshest)\b|\blinear[iy][sz]ab\w+|\bserializab\w+/i;
  return asked.test(text) && !waived.test(text);
}

