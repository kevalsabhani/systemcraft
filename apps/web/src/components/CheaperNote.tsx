// More traffic can cost less than today, which looks like a mistake. It is the billing: with no peak set, every copy is
// billed all month; once a peak is set, the copies only the peak needs are billed for the peak hours alone.
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { billedLess, money } from "../format";

export function CheaperNote({ arch, k, today, asIs, resized, className = "mt-2" }: { arch: Architecture; k: number; today: EngineResult; asIs: EngineResult; resized?: EngineResult; className?: string }) {
  const peak = arch.workload.peakMultiplier ?? 1, last = resized ?? asIs;
  if (billedLess(today, asIs)) return (
    <p data-testid="cheaper-note" className={`${className} rounded-lg bg-indigo-50 px-2.5 py-2 text-xs leading-relaxed text-indigo-950`}>
      {resized ? <>The resized design switches its extra replicas off between peaks. Kept on all month, it would cost {money(resized.costAlways.value, true)}.</>
        : <>Every replica stays on all month here, as today. With some switched off between peaks it would cost {money(asIs.monthlyCost.value, true)}.</>}
    </p>
  );
  if (k < peak && last.monthlyCost.value !== null && today.monthlyCost.value !== null && last.monthlyCost.value < today.monthlyCost.value)
    return <p data-testid="cheaper-note" className={`${className} rounded-lg bg-indigo-50 px-2.5 py-2 text-xs leading-relaxed text-indigo-950`}>{k}× is below today's peak of {peak}×, so less extra capacity is needed.</p>;
  const all = last.costAlways.value;
  if (k <= 1 || all === null || last.monthlyCost.value === null || all <= last.monthlyCost.value) return null;
  return <p data-testid="peak-billing" className={`${className} text-xs leading-relaxed text-slate-600`}>Replicas that only the peak needs are billed for peak hours alone. If they ran all month, {resized ? "the resized design" : "this design"} would cost {money(all, true)}.</p>;
}
