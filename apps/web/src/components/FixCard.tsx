// The cheapest fix, shown where the problem is: the Overview of a failing design (Sizer "repair": resize only what
// fails, keep the rest) and the Inspector of a limiting part (Sizer "node": resize that part only). The Sizer runs
// in a worker, so editing stays fast.
import { useEffect, useState } from "react";
import type { Architecture, EngineResult, Mutation } from "@systemcraft/shared";
import { mutationId, type SizerOutput } from "@systemcraft/engine";
import { inBackground } from "../background";
import type { Fix } from "../jobs";
import { applyDesign, setState, toast } from "../store";
import { missedLimits, money, overloadedRun, signed } from "../format";
import { describeChange } from "../format";

function useRepair(arch: Architecture, active: boolean, node?: string): Fix | null | "pending" {
  const [out, setOut] = useState<Fix | null | "pending">("pending");
  useEffect(() => {
    if (!active) { setOut(null); return; }
    setOut("pending");
    let live = true;
    const t = setTimeout(() => { // after a pause in editing
      (node ? inBackground("fix-part", "fixPart", arch, node) : inBackground("fix", "fix", arch)).then((f) => { if (live) setOut(f); }, () => { if (live) setOut(null); });
    }, 120);
    return () => { live = false; clearTimeout(t); };
  }, [arch, active, node]);
  return out;
}

/** Every change a fix makes, listed before the button that applies it. */
export function ChangeList({ mutations, arch }: { mutations: Mutation[]; arch: Architecture }) {
  const [all, setAll] = useState(false);
  const ms = mutations.filter((m) => m.kind !== "set_workload");
  if (!ms.length) return <p className="mt-1 text-xs text-slate-700">No change is needed.</p>;
  const list = all || ms.length <= 5 ? ms : ms.slice(0, 4);
  return (
    <>
      <ul className="sc-scroll mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4 text-xs leading-relaxed text-slate-700">{list.map((m) => <li key={mutationId(m)}>{describeChange(m, arch)}</li>)}</ul>
      {list.length < ms.length && <button className="mt-0.5 block text-xs font-medium text-indigo-700 hover:underline" onClick={() => setAll(true)}>Show all {ms.length} changes</button>}
    </>
  );
}

/** Overview: the cheapest resize that makes a failing design pass. */
export function CheapestFixCard({ arch, result }: { arch: Architecture; result: EngineResult }) {
  const active = result.verdict === "INFEASIBLE";
  const out = useRepair(arch, active);
  if (!active) return null;
  if (out === "pending") return <div className="mt-3 rounded-xl bg-white/60 px-3 py-2.5 text-xs text-slate-600">Calculating a suggested fix…</div>;
  const s = out?.fix ?? null;
  const load = overloadedRun(result) ? out?.load ?? null : null;
  const ok = s && s.architecture && s.result && s.result.verdict === "FEASIBLE";
  const before = result.monthlyCost.value;
  const after = ok ? s!.result!.monthlyCost.value : null;
  return (
    <div data-testid="cheapest-fix" className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/80 px-3 py-2.5">
      <div className="text-[13px] font-semibold text-indigo-950">{ok ? "Suggested fix" : "Resizing alone is not enough"}{ok && <span className="block text-xs font-normal text-slate-700">The lowest-cost resize that passes. Other component types may cost less: <button className="font-medium text-indigo-700 hover:underline" onClick={() => setState({ tab: "ai", aiTab: "architect", architectAsk: true })}>find the lowest-cost design</button></span>}</div>
      {ok ? (
        <>
          <ChangeList mutations={s!.mutations} arch={arch} />
          <p className="mt-1 text-xs leading-relaxed text-slate-700">Total {money(after, true)}{before !== null && after !== null ? <> ({signed(after - before, "usd_per_month")})</> : null}, and every check passes.</p>
          <div className="mt-2 flex gap-2">
            <button className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800" onClick={() => { applyDesign(s!.architecture!, { keepWorkload: true }); toast("Applied the suggested fix. Ctrl+Z undoes it."); }}>Apply fix</button>
            <button className="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white" onClick={() => setState({ overlay: { label: "Suggested fix", result: s!.result!, arch: s!.architecture! } })}>View on canvas</button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-xs leading-relaxed text-slate-700">{out?.proven ? "No size of these components passes every check (proven)." : "No resize that passes every check was found."} The design needs other component types.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800" onClick={() => setState({ tab: "ai", aiTab: "architect", architectAsk: true })}>Find a design that passes</button>
            <button className="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white" onClick={() => setState({ tab: "scenarios", whatIf: "swap" })}>Change a component</button>
          </div>
        </>
      )}
      {!ok && load && (
        <div data-testid="load-fix" className="mt-2 border-t border-indigo-200/70 pt-2">
          <p className="text-xs leading-relaxed text-slate-700"><b className="font-semibold">To handle the load without meeting every limit:</b> it costs {money(load.result!.monthlyCost.value, true)} in total and misses {missedLimits(load.result!, load.architecture!)}.</p>
          <ChangeList mutations={load.mutations} arch={arch} />
          <button className="mt-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50" onClick={() => { applyDesign(load.architecture!, { keepWorkload: true }); toast("Resized to carry the load. Ctrl+Z undoes it."); }}>Use these sizes</button>
        </div>
      )}
    </div>
  );
}

/** Inspector: resize just this part so its own checks pass. */
export function FixThisPart({ arch, nodeId, label }: { arch: Architecture; nodeId: string; label: string }) {
  const out = useRepair(arch, true, nodeId);
  if (out === "pending") return <div className="mt-2 text-xs text-slate-600">Calculating a fix for this component…</div>;
  const s = out?.fix ?? null;
  const ok = s && s.architecture && s.mutations.some((m) => m.kind !== "set_workload");
  if (!ok) return <div className="mt-2 text-xs text-slate-600">Resizing this component alone doesn't fix it.</div>;
  return (
    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-xs text-rose-900">
      <span className="min-w-0">{s!.mutations.filter((m) => m.kind !== "set_workload").map((m) => describeChange(m, arch)).join("; ")}{s!.result?.monthlyCost.value != null ? <> · total {money(s!.result.monthlyCost.value, true)}</> : null}</span>
      <button data-testid="fix-this-part" className="shrink-0 rounded-md bg-slate-900 px-2 py-0.5 font-medium text-white hover:bg-slate-800" onClick={() => { applyDesign(s!.architecture!, { keepWorkload: true }); toast(`Resized ${label}. Ctrl+Z undoes it.`); }}>Fix this component</button>
    </div>
  );
}
