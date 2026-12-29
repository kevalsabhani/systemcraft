// "Confidence if capacity varies by 20%": the verdict re-checked on plausible variations of the design's assumptions (engine
// confidence(): every bounded part's capacity × a factor in [0.8, 1.2], cache hit ratios ± 0.10, 200 runs).
// A passing design whose busiest part runs at 75% or more is flagged "at risk": that is where a measured database's
// latency rose sharply (docs/RELIABILITY.md §3), whatever the queueing formula says.
import { costBasis, oldPrices } from "@systemcraft/knowledge";
import { Info } from "./Info";
import { AT_RISK_UTILISATION, type ConfidenceResult } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import { reveal, useStore } from "../store";
import { money, today } from "../format";
import { Disclosure } from "./kit";
import { numberFormat } from "../format";

export function toneOf(c: ConfidenceResult): "good" | "warn" | "bad" {
  if (c.verdict !== "FEASIBLE") return c.passPct > 0 ? "warn" : "bad";
  if (c.passPct >= 95 && !c.atRisk) return "good";
  return c.passPct >= 70 ? "warn" : "bad";
}
const TONE = {
  good: "bg-emerald-50 text-emerald-800 ring-emerald-300/60",
  warn: "bg-amber-50 text-amber-900 ring-amber-300/60",
  bad: "bg-rose-50 text-rose-800 ring-rose-300/60",
};
const pct = (v: number) => `${numberFormat(0).format(v)}%`;
/** A share from 200 random runs carries about ±3% of sampling noise, so it is shown to the nearest 5%
 *  (exact figures are in Prove it). 0% and 100% mean every run agreed, so they stay exact. */
export function approxPct(v: number): string {
  if (v >= 100) return "100%";
  if (v <= 0) return "0%";
  return `≈${Math.min(95, Math.max(5, Math.round(v / 5) * 5))}%`;
}

/** One line for tooltips and the chip. */
export function confidenceLine(c: ConfidenceResult, withRisk = true): string {
  if (c.verdict === "FEASIBLE") return `Passes in ${approxPct(c.passPct)} of ${c.trials} plausible variations${withRisk && c.atRisk ? `; ${c.atRisk.label} runs at ${pct(c.atRisk.utilisationPct)}, in the at-risk range` : ""}`;
  return c.passPct > 0 ? `Could pass in ${approxPct(c.passPct)} of ${c.trials} plausible variations` : `Fails in every one of ${c.trials} plausible variations`;
}

const ASKS = "Confidence if capacity varies by 20%";

/** What the estimate says in a few words: "≈75% likely", and "over 95% likely" when every variation passes, since trials never prove it. The colour carries the warning. */
function ConfidenceChip({ c }: { c: ConfidenceResult }) {
  const text = `${c.verdict === "FEASIBLE" && c.passPct >= 100 ? "over 95%" : approxPct(c.passPct)} likely`;
  return <span data-testid="confidence-chip" className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${TONE[toneOf(c)]}`} title={confidenceLine(c)}>{text}</span>;
}

/** Summary: one line with the answer; the reasons open below it. */
export function ConfidenceCard({ arch }: { arch: Architecture }) {
  const conf = useStore((s) => s.confidence);
  if (!conf || arch.nodes.length === 0) return null;
  const c = conf.status === "ready" ? conf.value : null;
  if (!c) return <div className="flex h-9 items-center justify-between px-1 pl-7 text-[13px] text-slate-600"><span>{ASKS}</span><span className="text-xs">checking…</span></div>;
  if (c.verdict !== "FEASIBLE" && c.passPct === 0) return null; // it fails in every variation: the checks above already say so
  return (
    <div data-tour="confidence">
      <Disclosure label={<span className="flex items-center justify-between gap-2">{ASKS}<ConfidenceChip c={c} /></span>}>
        <div className="space-y-2 text-xs leading-relaxed text-slate-700">
          <p>{confidenceLine(c, false)}. Real capacity differs from published figures, so each component's capacity was varied by up to ±{c.spread * 100}% and each cache hit ratio by ±{c.hitSpread}, and the design checked again.</p>
          {c.atRisk && (
            <p>
              <b className="font-semibold text-slate-900">Little headroom:</b>{" "}
              <button className="font-medium text-indigo-700 underline decoration-dotted underline-offset-2" onClick={() => reveal(c.atRisk!.nodeId)}>{c.atRisk.label}</button>{" "}
              runs at {pct(c.atRisk.utilisationPct)}. Above about {AT_RISK_UTILISATION}%, a measured database slowed down many times faster than the model predicts.
            </p>
          )}
          {c.breakers.length > 0 && (
            <p>
              <b className="font-semibold text-slate-900">Causes of failure:</b>{" "}
              {c.breakers.map((b, i) => (
                <span key={b.nodeId}>
                  {i > 0 ? ", " : ""}
                  <button className="font-medium text-indigo-700 underline decoration-dotted underline-offset-2" onClick={() => reveal(b.nodeId)}>{b.label}</button> ({approxPct(b.sharePct)} of failures)
                </span>
              ))}.
            </p>
          )}
          {c.repairCost && (
            <p>
              <b className="font-semibold text-slate-900">Extra cost to stay within limits</b> when capacity comes in lower: about {money(c.repairCost.p50, true)}{c.repairCost.p90 !== c.repairCost.p50 && <>, up to {money(c.repairCost.p90, true)} in the worst tenth of cases</>}{c.unfixable ? `; in ${c.unfixable} of ${c.unfixable + c.repairCost.trials} checked cases resizing alone isn't enough` : ""}.
            </p>
          )}
        </div>
      </Disclosure>
    </div>
  );
}

/** Beside the verdict: that the cost is an estimate, and how old its prices are. */
export function EstimateNote({ arch }: { arch: Architecture }) {
  const b = costBasis(arch.profile, arch.workload.includeTransferOut), old = oldPrices(b, today());
  return (
    <p data-testid="estimate" className="mt-3 text-xs leading-relaxed text-slate-600">
      <b className="font-semibold text-slate-800">{b.title}.</b> {b.prices} <Info about="what the cost includes">{b.included} {b.excluded}</Info>
      {old && <span className="mt-1 block font-medium text-amber-800">{old}</span>}
    </p>
  );
}

/** What the cost figure leaves out, under where the money goes. */
export function CostLeavesOut({ arch }: { arch: Architecture }) {
  const b = costBasis(arch.profile, arch.workload.includeTransferOut);
  return (
    <Disclosure label="What this cost leaves out" className="mt-2">
      <p className="text-xs leading-relaxed text-slate-600">{b.excluded} {arch.profile === "production" && "Log volume and connection reuse are assumptions, so check them against your own system."}</p>
    </Disclosure>
  );
}
