// An extractor that shares no code with the grounding gate: every numeral in the answer a person sees must sit inside a
// token's text (or a part's own name). What is left over was typed by the model.
import type { Architecture } from "@systemcraft/shared";

export function untraced(rendered: string, tokenTexts: string[], arch: Architecture): string[] {
  let t = rendered;
  for (const x of [...tokenTexts].sort((a, b) => b.length - a.length)) if (x) t = t.split(x).join(" ");
  for (const n of arch.nodes) t = t.split(n.id).join(" ").split(n.label ?? n.id).join(" ");
  // "the two options" counts the answer's own options; any other counting word is a figure nobody computed
  t = t.replace(/\b(?:the|these|those|both|all|other)\s+(?:two|three|four)\b/gi, " ");
  return [...t.matchAll(/\d[\d,.]*|\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|dozen|twice|half|halve[sd]?|doubled?|doubles|tripled?|triples)\b/gi)].map((m) => m[0]);
}
