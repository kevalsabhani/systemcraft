// Comparison view: one column per run; the first is the reference. Rows in a fixed order, then one block per changed node.
// Every difference beside a later run comes from compare(reference, run).
import { useMemo, useState, type ReactNode } from "react";
import type { Architecture, ComparisonResult, EngineResult, FigureDiff, PValue } from "@systemcraft/shared";
import { compare } from "@systemcraft/engine";
import { addSnapshot, designOptions, getState, go, keepLasting, loadArch, openDesign, removeSnapshot, safeRun, setState, useStore } from "../store";
import { Button, Section, Select, VerdictBadge } from "../components/ui";
import { Num } from "../components/Num";
import { Block, Delta as Change, Muted } from "../components/kit";
import { bindingCheck, fullest, healthStyle, signed, costAgainst, signedDelta, VERDICT_WORD } from "../format";
import { CARD, PageFrame } from "../components/PageFrame";
import { AzureCard, CloudBaseline, RegionsCard } from "./Clouds";
import { designDiff } from "../diff";
import { tierLabel } from "../format";
import { describeChange } from "../format";

/** One kind of difference in the whole table: signed, green for better and red for worse, with its share beside it. */
function Delta({ d }: { d: FigureDiff | undefined }) {
  if (!d || d.delta === null) return null; // the two values stand above it, and say why there is no difference
  if (d.direction === "same") return <span className="text-[11px] text-slate-600">no change</span>;
  return <span className="text-[11px]"><Change value={d.delta} text={signedDelta(d.delta, d.unit)} />{d.unit !== "percent" && d.ratioPct !== null ? <span className="text-slate-600"> ({signed(Math.round((d.ratioPct - 100) * 100) / 100, "percent")})</span> : null}</span>;
}

/** The same part and figure as the Summary names, with any part that runs over at the peak and catches up from its queue. */
export function Fullest({ r }: { r: EngineResult }) {
  const top = fullest(r), behind = r.nodes.filter((n) => n.health === "saturated_draining");
  if (!top) return <span className="text-slate-600">n/a</span>;
  return <><Num pv={top.utilisation} format="short" /> <span className="text-[11px] text-slate-600">{top.label}</span>{behind.map((n) => <span key={n.nodeId} className="block text-[11px] text-slate-600"><Num pv={n.utilisation} format="short" /> {n.label}, clears its backlog later</span>)}</>;
}

/** A difference that cannot be a number: one of the two designs is overloaded, so requests wait for ever there. */
function overloadChange(a: PValue, b: PValue): string | null {
  const full = (p: PValue) => p.state === "SATURATED";
  return full(a) && !full(b) ? "no longer overloaded" : !full(a) && full(b) ? "now overloaded" : full(a) ? "still overloaded" : null;
}

function DeltaPv({ pv, a, b }: { pv: PValue; a?: PValue; b?: PValue }) {
  const said = a && b ? overloadChange(a, b) : null;
  if (said) return <span className={`text-[11px] font-medium ${said.startsWith("no longer") ? "text-emerald-700" : "text-rose-700"}`}>{said}</span>;
  return pv.state && pv.state !== "OK" ? <span className="text-[11px] text-slate-600">n/a</span> : <span className="text-[11px]"><Change value={pv.value} text={signed(pv.value, pv.unit)} /></span>;
}

const peakOf = (r: EngineResult) => r.figures["input.peak_multiplier"]?.value ?? 1;

/** Compare: designs and versions side by side, then the same design on other clouds and in other regions. */
export function ComparePage() {
  const empty = useStore((s) => s.arch.nodes.length === 0);
  return (
    <PageFrame title="Compare" wide>
      <div className={CARD}><ComparisonPanel /></div>
      {!empty && (
        <section>
          <h2 className="text-base font-semibold">Other clouds and regions</h2>
          <p className="mt-1 text-sm text-slate-600">The cost of the current design at other list prices.</p>
          <CloudBaseline />
          <div className="mt-3 grid items-start gap-4 lg:grid-cols-2">
            <div className={CARD}><RegionsCard open /></div>
            <div className={CARD}><AzureCard open /></div>
          </div>
        </section>
      )}
    </PageFrame>
  );
}

/** Puts one of the compared designs on the canvas. */
function openRef(ref: string, arch: Architecture) {
  if (ref.startsWith("design:")) openDesign(ref.slice("design:".length)); else loadArch(arch, { fit: true, team: getState().snapshots.find((x) => x.id === ref)?.team });
  go("editor");
}

function ComparisonPanel() {
  const s = useStore((x) => x);
  const opts = useMemo(() => designOptions(s), [s.arch, s.snapshots, s.designs, s.mine]); // eslint-disable-line react-hooks/exhaustive-deps
  const [name, setName] = useState("");
  const refs = s.compareRefs.length ? s.compareRefs : ["current"];
  const cols = refs.map((ref) => opts.find((o) => o.ref === ref) ?? opts[0]);
  const runs = useMemo(() => cols.map((c) => (c.ref === "current" ? s.result : safeRun(c.arch))), [cols.map((c) => c.ref).join("|"), s.result, s.snapshots, s.designs]); // eslint-disable-line react-hooks/exhaustive-deps
  const cmps: (ComparisonResult | null)[] = useMemo(() => runs.map((r, i) => (i === 0 ? null : compare(runs[0], r))), [runs]);
  const setRefs = (fn: (r: string[]) => string[]) => setState((st) => ({ compareRefs: fn(st.compareRefs.length ? st.compareRefs : ["current"]) }));
  const diffOf = (i: number, fig: string) => cmps[i]?.diffs.find((d) => d.figure === fig);

  // changed nodes: present in only some runs, or with a figure that moved (from compare), or a different size
  const changed = useMemo(() => {
    const ids = new Set<string>();
    const all = new Set(runs.flatMap((r) => r.nodes.map((n) => n.nodeId)));
    for (const id of all) {
      const pres = runs.map((r) => r.nodes.find((n) => n.nodeId === id));
      if (pres.some((p) => !p)) { ids.add(id); continue; }
      if (pres.some((p) => p!.tierId !== pres[0]!.tierId || p!.replicas !== pres[0]!.replicas || p!.type !== pres[0]!.type || p!.health !== pres[0]!.health)) { ids.add(id); continue; }
      if (cmps.some((c) => c?.diffs.some((d) => d.figure.startsWith(`node.${id}.`) && (d.direction === "up" || d.direction === "down")))) ids.add(id);
    }
    return [...ids].sort();
  }, [runs, cmps]);

  const row = (label: string, cell: (r: EngineResult, i: number) => ReactNode, delta?: (i: number) => ReactNode) => (
    <tr key={label} className="border-t border-slate-200 align-top">
      <td className="py-1.5 pr-3 leading-5 text-slate-600">{label}</td>
      {runs.map((r, i) => <td key={i} className="py-1.5 pr-3 leading-5">{cell(r, i)}{i > 0 && delta && <div>{delta(i)}</div>}</td>)}
    </tr>
  );
  const nodeOf = (r: EngineResult, id: string) => r.nodes.find((n) => n.nodeId === id);

  return (
    <div>
      <Section title="Choose designs">
        <div className="max-w-2xl space-y-1.5">
          {cols.map((c, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="w-14 text-xs font-medium text-slate-600">{i === 0 ? "Compare" : "with"}</span>
              <Select ariaLabel={`Design ${i + 1}`} className="min-w-0 flex-1" value={c.ref} onChange={(v) => setRefs((r) => r.map((x, k) => (k === i ? v : x)))} options={opts.map((o) => ({ value: o.ref, label: o.name }))} />
              {i > 0 && <Button size="xs" variant="ghost" onClick={() => setRefs((r) => r.filter((_, k) => k !== i))} aria-label={`Remove ${c.name}`}>✕</Button>}
            </div>
          ))}
          {refs.length < 5 && (
            <div className="flex items-center gap-2">
              <span className="w-14 text-xs font-medium text-slate-600">with</span>
              <Select ariaLabel="Add a design" className="min-w-0 flex-1" value="" onChange={(v) => v && setRefs((r) => [...r, v])} options={[{ value: "", label: refs.length > 1 ? "Add another…" : "Choose a design…" }, ...opts.filter((o) => !refs.includes(o.ref)).map((o) => ({ value: o.ref, label: o.name }))]} />
            </div>
          )}
        </div>
        <Muted className="mt-3">Save the current design as a version, then keep editing. The Summary in the editor then says what your edits changed.</Muted>
        <div className="mt-2 flex max-w-2xl items-center gap-2">
          <input className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" placeholder={`Version ${s.snapshots.length + 1}`} aria-label="Name for this version" value={name} onChange={(e) => setName(e.target.value)} />
          <Button size="xs" onClick={() => { keepLasting(); const sn = addSnapshot(name || `Version ${s.snapshots.length + 1}`, s.arch); setName("");
            // "save, then edit" reads forwards: the saved version is the reference and the design being edited is compared with it
            setRefs((r) => (r.length === 1 && r[0] === "current" ? [sn.id, "current"] : [...r, sn.id])); }}>Save this version</Button>
        </div>
      </Section>

      {runs.length > 1 && (
        <Block title="At a glance">
          <div className="grid gap-3 sm:grid-cols-2">
            {cols.slice(1).map((c, k) => {
              const i = k + 1; const cm = cmps[i]!;
              const cost = costAgainst(runs[0], runs[i]);
              const busier = runs[0].figures["input.rps"]?.value !== runs[i].figures["input.rps"]?.value || peakOf(runs[0]) !== peakOf(runs[i]);
              return (
                <div key={i} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-slate-900">{c.name}</span>
                    <VerdictBadge verdict={runs[i].verdict} />
                  </div>
                  <div className="mt-1.5 text-[11px] text-slate-600">compared with {cols[0].name}{cm.verdictChanged && <b className={`ml-1 font-semibold ${cm.b.verdict === "FEASIBLE" ? "text-emerald-700" : "text-rose-700"}`}>({VERDICT_WORD[cm.a.verdict]} → {VERDICT_WORD[cm.b.verdict]})</b>}</div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                    <div><div className="text-[11px] text-slate-600">{cost.kept ? "Cost, every replica on all month" : "Cost"}</div><Change value={cost.value} text={signed(cost.value, "usd_per_month")} /></div>
                    <div><div className="text-[11px] text-slate-600">Latency</div>{overloadChange(cm.latency.a, cm.latency.b) ? <DeltaPv pv={cm.latency.delta} a={cm.latency.a} b={cm.latency.b} /> : <Change value={cm.latency.delta.value} text={signed(cm.latency.delta.value, "ms")} />}</div>
                  </div>
                  {busier && <p data-testid="other-traffic" className="mt-2 text-[11px] leading-relaxed text-amber-800">The two carry different traffic, so part of the difference comes from that and not from the design.</p>}
                </div>
              );
            })}
          </div>
        </Block>
      )}

      {runs.length > 1 && <Section title="Side by side" collapsible defaultOpen>
        <div className="overflow-x-auto">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-slate-600">
                <td />
                {cols.map((c, i) => <th key={i} className="py-1 pr-3 font-medium">{c.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {row("Verdict", (r) => <span className="inline-flex items-center gap-1"><VerdictBadge verdict={r.verdict} />{bindingCheck(r) && <span className="text-[10px] font-semibold text-red-700">{bindingCheck(r)}</span>}</span>, (i) => cmps[i]?.verdictChanged ? <span className="text-[11px] text-amber-700">changed</span> : <span className="text-[11px] text-slate-600">same</span>)}
              {row("Traffic", (r) => <span className="tabular-nums">{r.figures["input.rps"]?.value != null ? <><Num pv={r.figures["input.rps"]} />{(r.figures["input.peak_multiplier"]?.value ?? 1) > 1 ? <>, peaks of <Num pv={r.figures["input.peak_multiplier"]} /></> : ", no peak"}</> : "n/a"}</span>)}
              {row("Total cost", (r) => <Num pv={r.monthlyCost} />, (i) => <Delta d={diffOf(i, "total.cost")} />)}
              {runs.some((r) => r.costAlways.value !== r.monthlyCost.value) && row("Cost, every replica on all month", (r) => <Num pv={r.costAlways} />, (i) => <Delta d={diffOf(i, "total.cost.always")} />)}
              {row("Latency", (r) => <Num pv={r.latency.mean} />, (i) => (overloadChange(cmps[i]!.latency.a, cmps[i]!.latency.b) ? <DeltaPv pv={cmps[i]!.latency.delta} a={cmps[i]!.latency.a} b={cmps[i]!.latency.b} /> : <Delta d={diffOf(i, "path.worst.latency")} />))}
              {row("Average request", (r) => <Num pv={r.latency.expected} />, (i) => <Delta d={diffOf(i, "path.expected.latency")} />)}
              {row("Busiest component", (r) => <Fullest r={r} />)}
              {changed.map((id) => {
                const label = runs.map((r) => nodeOf(r, id)?.label).find(Boolean) ?? id;
                return [
                  <tr key={`h-${id}`}><td colSpan={runs.length + 1} className="pt-3 text-[11px] font-semibold text-slate-700">{label}</td></tr>,
                  row(`size`, (r) => { const n = nodeOf(r, id); return n ? <span>{tierLabel(n.tierId)} × {n.replicas}</span> : <span className="text-slate-600">absent</span>; }),
                  row(`health`, (r) => { const n = nodeOf(r, id); return n ? <span className={healthStyle(n.health).text}>{healthStyle(n.health).label}</span> : "—"; }),
                  row(`utilization`, (r) => { const n = nodeOf(r, id); return n ? (n.utilisation ? <Num pv={n.utilisation} /> : "no limit") : "—"; }, (i) => <Delta d={diffOf(i, `node.${id}.utilisation`)} />),
                  row(`time`, (r) => { const n = nodeOf(r, id); return n ? <Num pv={n.latency} /> : "—"; }, (i) => {const a = nodeOf(runs[0], id), b = nodeOf(runs[i], id); return a && b && overloadChange(a.latency, b.latency) ? <DeltaPv pv={b.latency} a={a.latency} b={b.latency} /> : <Delta d={diffOf(i, `node.${id}.latency`)} />; }),
                  row(`cost`, (r) => { const n = nodeOf(r, id); return n ? <Num pv={n.monthlyCost} /> : "—"; }, (i) => <Delta d={diffOf(i, `node.${id}.cost`)} />),
                ];
              })}
            </tbody>
          </table>
        </div>
        {runs.some((r) => r.costAlways.value !== r.monthlyCost.value) && <Muted className="mt-2">Total cost counts the replicas that only a peak needs for the hours of the peak. The row below it counts every replica all month.</Muted>}
        {changed.length === 0 && runs.length > 1 && <div className="mt-2 text-xs text-slate-600">No component differs between the versions.</div>}
        <div className="mt-2 flex flex-wrap gap-2">
          {cols.map((c, i) => c.ref !== "current" && <Button key={i} size="xs" onClick={() => openRef(c.ref, c.arch)}>Open {c.name}</Button>)}
        </div>
      </Section>}

      {cols.length > 1 && (
        <Section title="Differences" collapsible defaultOpen={false}>
          {cols.slice(1).map((c, k) => {
            const muts = designDiff(cols[0].arch, c.arch);
            return (
              <div key={k} className="mb-2 text-xs">
                <div className="font-semibold text-slate-700">From {cols[0].name} to {c.name}</div>
                {muts.length === 0 ? <div className="text-slate-600">Same design.</div> : (
                  <ul className="list-disc pl-5 text-slate-700">{muts.map((m, j) => <li key={j}>{describeChange(m, cols[0].arch)}</li>)}</ul>
                )}
              </div>
            );
          })}
        </Section>
      )}

      {s.snapshots.length > 0 && (
        <Section title="Saved versions" collapsible defaultOpen>
          <p className="mb-2 text-xs leading-relaxed text-slate-600">Kept in this browser only. <b className="font-medium">Download all</b> under My designs saves them too.</p>
          <ul className="max-w-2xl space-y-1 text-[13px]">
            {s.snapshots.map((sn) => (
              <li key={sn.id} className="flex items-center gap-2">
                <span className="flex-1 truncate">{sn.name}</span>
                <span className="text-slate-600">{new Date(sn.at).toLocaleString()}</span>
                <Button size="xs" variant="ghost" aria-label={`Open ${sn.name}`} onClick={() => openRef(sn.id, sn.arch)}>Open</Button>
                <Button size="xs" variant="ghost" aria-label={`Delete ${sn.name}`} onClick={() => removeSnapshot(sn.id)}>✕</Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
