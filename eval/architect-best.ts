// The cheapest design that further search finds for each Architect case: every sequence of up to two changes, then a
// third change on top of the 20 cheapest. The Architect may try far fewer; run-eval.ts compares the two.
import type { Architecture } from "@systemcraft/shared";
import { applyMutation, balancerFeedsQueue, breaksConstraint, listCacheRemovals, listMutations, mutationId, size, violates } from "@systemcraft/engine";
import type { ARCH_CASES } from "./architect-cases";

export function furtherSearch(c: (typeof ARCH_CASES)[number]): { cost: number | null; changes: string[]; designs: number } {
  const base = c.build(), seen = new Set<string>();
  type Found = { arch: Architecture; path: string[]; cost: number; keeps: boolean; ok: boolean };
  const at = (arch: Architecture, path: string[]): Found | null => {
    const key = JSON.stringify([arch.nodes.map((n) => [n.id, n.type]).sort(), arch.edges.map((e) => [e.from, e.to, e.mode, e.traffic]).sort()]);
    if (seen.has(key)) return null;
    seen.add(key);
    const s = size(arch, { mode: "optimise", enforceBudget: true, enforceLatency: true });
    const keeps = !(c.constraints ?? []).some((q) => violates(s.architecture ?? arch, q));
    return { arch, path, cost: s.result?.monthlyCost.value ?? Infinity, keeps, ok: s.result?.verdict === "FEASIBLE" };
  };
  // putting back a cache that was taken out would swap the stated hit ratio for the default one, which is no saving
  const reset = (f: Found, id: string) => id.startsWith("insert_cache:") && f.path.some((p) => p.startsWith("bypass_node:"));
  const next = (f: Found): Found[] => [...listMutations(f.arch), ...listCacheRemovals(f.arch)].filter((m) => !balancerFeedsQueue(f.arch, m) && !breaksConstraint(f.arch, m, c.constraints ?? []) && !reset(f, mutationId(m))).flatMap((m) => { const a = applyMutation(f.arch, m); const x = a.ok ? at(a.arch, [...f.path, mutationId(m)]) : null; return x ? [x] : []; });
  const start = at(base, [])!, one = next(start), two = one.flatMap(next);
  // designs that keep the rules come first: a third change is worth trying on those
  const all = [start, ...one, ...two].sort((a, b) => Number(b.keeps) - Number(a.keeps) || a.cost - b.cost);
  all.push(...all.slice(0, 20).flatMap(next));
  // the Architect's own order: a passing design that keeps every rule first; when no passing design keeps them, the
  // cheapest passing one, which the Architect then reports as breaking the rule
  const best = all.filter((f) => f.ok).sort((a, b) => Number(b.keeps) - Number(a.keeps) || a.cost - b.cost)[0];
  return { cost: best?.cost ?? null, changes: best?.path ?? [], designs: seen.size };
}
