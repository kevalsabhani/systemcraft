// What-if panel: one question at a time. Traffic surge (as is versus resized), bigger machine versus more copies
// for one part, and swapping a part (or turning a direct call into a queued write). Each answer leads with a sentence and a
// few figures; the full tables sit behind "Show …" toggles. Every number comes from the engine, every difference from compare().
import { TOOL } from "../names";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Architecture, EngineResult, Mutation, NodeResult, ScenarioRequest, ScenarioStep } from "@systemcraft/shared";
import {
  compare, listMutations, mutationId, nodePasses, surge, type swapScenario,
  type ScaleOption, type SurgeResult,
} from "@systemcraft/engine";
import { getType, insertType, type Attributes } from "@systemcraft/knowledge";
import { api, errorText } from "../api";
import { inBackground } from "../background";
import { applyDesign, reveal, sendToCompare, setState, trySurge, undo, updateNode, useStore, type WhatIfTool } from "../store";
import { Button, ErrorNote, Select, Spinner, VerdictBadge } from "../components/ui";
import { Block, Card, Delta, Disclosure, Meter, Muted, Segmented, Task, TaskList } from "../components/kit";
import { Num } from "../components/Num";
import { CheaperNote } from "../components/CheaperNote";
import { failsText, fullest, healthStyle, VERDICT_WORD, billedLess, costAgainst, missedLimits, money, overloadedRun, signed } from "../format";
import { tierLabel } from "../format";
import { describeChange } from "../format";

type Level = 0 | 3 | 5 | 10;
const LEVEL_OPTS: { value: string; label: string }[] = [
  { value: "0", label: "Today" }, { value: "3", label: "3×" }, { value: "5", label: "5×" }, { value: "10", label: "10×" },
];
const atLevel = (arch: Architecture, l: Level) => (l ? surge(arch, l) : arch);

/** Scenarios: the list of changes to try first, then one tool at a time. */
export function ScenariosPanel() {
  const arch = useStore((s) => s.arch);
  const tool = useStore((s) => s.whatIf);
  const broken = useStore((s) => s.result.verdict === "INVALID");
  if (arch.nodes.length === 0) return <Block><Muted>Add components first, or open an example from My designs. Then try changes here without touching the design.</Muted></Block>;
  if (broken) return <Block><Muted>This design has errors, so nothing can be calculated yet. Fix what the Summary lists, then try changes here.</Muted><Button size="xs" className="mt-3" onClick={() => setState({ tab: "results", selection: null })}>See the errors</Button></Block>;
  if (tool === "surge") return <SurgeSection arch={arch} />;
  if (tool === "scale" || tool === "swap") return (
    <>
      <div className="px-4 pt-3.5"><Segmented<"scale" | "swap"> value={tool} onChange={(whatIf) => setState({ whatIf })} options={[{ value: "scale", label: "Size and replicas" }, { value: "swap", label: "Component type" }]} /></div>
      {tool === "scale" ? <ScaleSection arch={arch} /> : <SwapSection arch={arch} />}
    </>
  );
  if (tool === "failure") return <FailureSection arch={arch} />;
  const open = (whatIf: WhatIfTool) => () => setState({ whatIf });
  return (
    <TaskList intro="Test a change and see its effect on cost and latency. Your design does not change until you apply the result.">
      <Task title={TOOL.surge} text="See which component reaches its limit first, and the lowest-cost fix." onOpen={open("surge")}>
        {[3, 5, 10].map((k) => <Button key={k} size="xs" onClick={() => trySurge(k)}>{k}× traffic</Button>)}
      </Task>
      <Task title={TOOL.scale} text="Try a larger instance, more replicas, another database, a cache or a queue." onOpen={open("scale")} />
      <Task title={TOOL.failure} text="Lose one replica of each component, and see which ones the design cannot do without." onOpen={open("failure")} />
    </TaskList>
  );
}

function Stale({ show }: { show: boolean }) {
  return show ? <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">The design changed since this ran. Run it again for current numbers.</p> : null;
}

/** After "Use this": the result's figures were about the design as it was, so they make way for what happened. */
function Applied({ text }: { text: ReactNode }) {
  return (
    <div data-testid="applied" className="mt-4 rounded-lg bg-emerald-50 px-3 py-2.5 text-[13px] leading-relaxed text-emerald-950">
      <b className="font-semibold">Done.</b> {text}
      <div className="mt-2 flex gap-2"><Button size="xs" onClick={() => setState({ tab: "results", selection: null })}>See the Summary</Button><Button size="xs" variant="ghost" onClick={undo}>Undo</Button></div>
    </div>
  );
}

function HealthDot({ n }: { n: NodeResult | undefined }) {
  if (!n) return <span className="text-slate-600">–</span>;
  const hs = healthStyle(n.health);
  return <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${hs.text}`}><span className={`h-1.5 w-1.5 rounded-full ${hs.bar}`} />{hs.label}</span>;
}

/** One run as a compact column: verdict, cost, latency, and the change against today when `vs` is given. */
function RunCard({ title, r, highlight, vs }: { title: ReactNode; r: EngineResult; highlight?: boolean; vs?: EngineResult }) {
  const cmp = vs ? compare(vs, r) : null;
  // lower for the billing alone is no saving: the cost is then the one with today's billing
  const against = vs ? costAgainst(vs, r) : null, delta = against?.value ?? null, billing = !!against?.kept;
  const slower = cmp && (cmp.latency.delta.state ?? "OK") === "OK" ? cmp.latency.delta.value : null;
  return (
    <div className={`min-w-0 rounded-xl border p-2.5 ${highlight ? "border-indigo-200 bg-indigo-50/40" : "border-slate-200 bg-slate-50"}`}>
      <div className="truncate text-[11px] font-medium text-slate-600">{title}</div>
      <div className="mt-1.5"><VerdictBadge verdict={r.verdict} /></div>
      <div className="mt-2 break-words text-[12px] font-semibold leading-tight tabular-nums text-slate-900"><Num pv={billing ? r.costAlways : r.monthlyCost} /></div>
      {delta !== null && <div className="text-[11px] tabular-nums text-slate-600">{delta === 0 ? "same as today" : <Delta value={delta} text={`${signed(delta, "usd_per_month")}`} />}{billing && delta !== 0 && ", replicas on all month"}</div>}
      <div className="truncate text-[11px] tabular-nums text-slate-600"><Num pv={r.latency.mean} /></div>
      {slower !== null && slower !== 0 && <div className="text-[11px] tabular-nums"><Delta value={slower} text={signed(slower, "ms")} /></div>}
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>;
}

// ---------------------------------------------------------------- surge
function SurgeSection({ arch }: { arch: Architecture }) {
  const now = useStore((s) => s.result);
  const [res, setRes] = useState<{ arch: Architecture; r: SurgeResult } | null>(null);
  const [applied, setApplied] = useState<{ k: number; to: EngineResult; from: EngineResult } | null>(null);
  const isApplied = applied && arch.workload.peakMultiplier === applied.k && now.runHash === applied.to.runHash;
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (k: number) => {
    setBusy(k); setErr(null); setApplied(null);
    try { setRes({ arch, r: await inBackground("surge", "surge", arch, k) }); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(null); }
  };
  const ask = useStore((s) => s.surgeAsk);
  useEffect(() => { if (ask !== null) { setState({ surgeAsk: null }); void run(ask); } }, [ask]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = res?.r;
  const todayPeak = arch.workload.peakMultiplier ?? 1;
  const node = (x: EngineResult, id: string) => x.nodes.find((n) => n.nodeId === id);
  const ids = r ? [...new Set([...r.base.nodes.map((n) => n.nodeId), ...r.scaled.result.nodes.map((n) => n.nodeId)])] : [];
  const resized = r ? ids.filter((id) => { const b = node(r.base, id), s = node(r.scaled.result, id); return b && s && (b.tierId !== s.tierId || b.replicas !== s.replicas); }) : [];
  /** every part that fails at that level, the ones that are over already today included */
  const failing = r ? r.unscaled.nodes.filter((n) => !nodePasses(r.unscaled, n.nodeId, res!.arch.workload.completionWindowMin ?? 60)).sort((a, b) => (b.utilisation?.value ?? 0) - (a.utilisation?.value ?? 0)).map((n) => n.nodeId) : [];
  const prov = res?.arch.workload.peakProvisioning ?? "during_peak";
  const extra = r ? costAgainst(r.base, r.scaled.result).value : null;
  const label = (id: string) => (r && (node(r.base, id)?.label ?? node(r.scaled.result, id)?.label)) ?? id;
  return (
    <Block>
      <Muted>Choose a peak as a multiple of normal traffic. The result shows the design as it is, and resized for that peak. To change the level on the canvas, open the <button className="font-medium text-indigo-700 hover:underline" onClick={() => setState({ stress: arch.workload.peakMultiplier ?? 1, ...(window.innerWidth < 1024 ? { panelOpen: false } : {}) })}>Stress test</button>.</Muted>
      {todayPeak > 1 && (
        // a surge sets the peak to k × normal traffic, so on a design that already peaks higher it is not an increase
        <Muted className="mt-1 text-amber-800">This design already peaks at {todayPeak}× normal traffic. A surge sets the peak to the level you pick, so {todayPeak >= 10 ? "every level here is" : `levels up to ${todayPeak}× are`} not more traffic than today.</Muted>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Segmented<string> value={r ? String(r.k) : ""} onChange={(v) => run(Number(v))} options={[...new Set([3, 5, 10, ...(r ? [r.k] : [])])].sort((x, y) => x - y).map((k) => ({ value: String(k), label: k <= todayPeak ? `${k}× (≤ today)` : `${k}×` }))} />
        {busy !== null && <Spinner label={`Running ${busy}×…`} />}
      </div>
      {isApplied && <Applied text={<>The design is now sized for {applied.k}× normal traffic, and its peak is set to {applied.k}×. It costs {money(applied.to.monthlyCost.value, true)}, against {money(applied.from.monthlyCost.value, true)} before.</>} />}
      <Stale show={!!res && res.arch !== arch} />
      {err && <div className="mt-2"><ErrorNote>{err}</ErrorNote></div>}
      {r && (
        <div className="mt-4">
          <p className="text-[13px] leading-relaxed text-slate-800">
            {r.survives
              ? <>{r.k <= todayPeak ? <>{r.k}× is not above today's peak of {todayPeak}×. </> : null}At {r.k}× the design {r.unscaled.verdict === "FEASIBLE" ? "passes as it is" : overloadedRun(r.unscaled) ? "is over capacity as it is" : "misses a limit as it is"}. {resized.length ? <>Resizing {resized.length} component{resized.length > 1 ? "s" : ""} {r.passes ? "handles it" : "carries the load"} for <b><Delta value={extra} text={extra === null ? "n/a" : signed(extra, "usd_per_month")} /></b>{" against today"}.</> : "No resizing is needed."}</>
              : <>At {r.k}× the design is over capacity, and resizing alone does not fix it.</>}
            {r.survives && !r.passes && <> <b className="text-rose-700">It then misses {missedLimits(r.scaled.result, arch)}</b>, and no resize that meets every limit was found. Try <b>Change a component</b>, or <b>Optimize → Find the lowest-cost design</b>.</>}
          </p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <RunCard title="Today" r={r.base} />
            <RunCard title={`${r.k}× as is`} r={r.unscaled} vs={r.base} />
            <RunCard title={`${r.k}× resized`} r={r.scaled.result} vs={r.base} highlight />
          </div>
          <CheaperNote arch={res!.arch} k={r.k} today={r.base} asIs={r.unscaled} resized={resized.length ? r.scaled.result : undefined} />
          {failing.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 text-xs font-medium text-slate-600">What is over capacity as it is, worst first</div>
              <ul className="space-y-1.5">
                {failing.map((id) => { const u = node(r.unscaled, id); return (
                  <li key={id} className="flex items-center gap-2 text-[13px]">
                    <button className="flex-1 truncate text-left text-slate-800 hover:text-indigo-700" onClick={() => reveal(id)}>{label(id)}{!r.newlyBottlenecked.includes(id) && <span className="ml-1.5 text-xs text-slate-600">already over capacity today</span>}</button>
                    <span className="text-xs tabular-nums text-rose-700">{u?.utilisation ? <Num pv={u.utilisation} /> : ""}</span>
                  </li>
                ); })}
              </ul>
            </div>
          )}
          {resized.length > 0 && (
            <div className="mt-3">
              <div className="mb-1.5 text-xs font-medium text-slate-600">Resized components</div>
              <ul className="space-y-1">
                {resized.map((id) => { const b = node(r.base, id)!, s = node(r.scaled.result, id)!; return (
                  <li key={id} className="text-[13px]">
                    <span className="block break-words font-medium text-slate-800">{label(id)}</span>
                    <span className="block text-xs text-slate-600">{tierLabel(b.tierId)} × {b.replicas} <span className="text-slate-300">→</span> <b className="font-medium text-slate-900">{tierLabel(s.tierId)} × {s.replicas}</b></span>
                  </li>
                ); })}
              </ul>
            </div>
          )}
          {r.scaled.sizer?.certificate && <Muted className="mt-2 text-amber-800">{r.scaled.sizer.certificate.statement}</Muted>}
          {r.scaled.error && <div className="mt-2"><ErrorNote>{r.scaled.error}</ErrorNote></div>}
          <Actions>
            <Button size="xs" variant="primary" onClick={() => { setApplied({ k: r.k, to: r.scaled.result, from: r.base }); setRes(null); applyDesign(r.scaled.architecture); }}>Use resized design</Button>
            <Button size="xs" onClick={() => setState({ overlay: { label: `${r.k}× surge, resized`, result: r.scaled.result, arch: r.scaled.architecture } })}>View on canvas</Button>
            <Button size="xs" variant="ghost" onClick={() => setState({ overlay: { label: `${r.k}× surge, as is`, result: r.unscaled, arch: res ? surge(res.arch, r.k) : undefined } })}>View as is</Button>
            <Button size="xs" variant="ghost" onClick={() => sendToCompare(`${r.k}× surge, resized`, r.scaled.architecture)}>Compare</Button>
          </Actions>
          <div className="mt-3 border-t border-slate-200 pt-1">
            <Disclosure label="Every component">
              <ul className="space-y-2.5">
                {ids.map((id) => { const b = node(r.base, id), u = node(r.unscaled, id), s = node(r.scaled.result, id); return (
                  <li key={id} className="text-xs">
                    <div className="flex justify-between gap-2"><span className="truncate font-medium text-slate-800">{label(id)}</span>{r.newlyBottlenecked.includes(id) && <span className="text-[10px] font-semibold text-rose-700">NEW LIMIT</span>}</div>
                    <div className="mt-1 grid grid-cols-3 gap-2 text-[11px] text-slate-600">
                      {[["Today", b], ["As is", u], ["Resized", s]].map(([t, n]) => (
                        <div key={t as string}><div>{t as string}</div><div className="text-slate-800">{(n as NodeResult | undefined)?.utilisation ? <Num pv={(n as NodeResult).utilisation} /> : "no limit"}</div><HealthDot n={n as NodeResult | undefined} /></div>
                      ))}
                    </div>
                  </li>
                ); })}
              </ul>
            </Disclosure>
            <Disclosure label="Extra cost under each billing mode">
              <div className="space-y-1 text-xs text-slate-600">
                <div className="flex justify-between"><span>Peak capacity billed only during peaks</span><span className={prov !== "always" ? "font-semibold text-slate-900" : ""}>{r.costToSurvive.duringPeak === null ? "n/a" : signed(r.costToSurvive.duringPeak, "usd_per_month")}</span></div>
                <div className="flex justify-between"><span>Peak capacity billed all month</span><span className={prov === "always" ? "font-semibold text-slate-900" : ""}>{r.costToSurvive.always === null ? "n/a" : signed(r.costToSurvive.always, "usd_per_month")}</span></div>
                {r.scaled.mutations.length > 0 && <ul className="mt-2 list-disc pl-4">{r.scaled.mutations.map((m) => <li key={mutationId(m)}>{describeChange(m, res!.arch)}</li>)}</ul>}
              </div>
            </Disclosure>
          </div>
        </div>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------- vertical vs horizontal
const KIND_LABEL: Record<string, string> = { vertical: "Larger instance", horizontal: "More replicas", cheapest: "Cheapest size" };

/** Two ways that end at the same size are one option, named for both. */
function distinct(options: ScaleOption[]): { o: ScaleOption; name: string }[] {
  const out: { o: ScaleOption; name: string }[] = [];
  for (const o of options) {
    const same = o.feasible ? out.find((x) => x.o.feasible && x.o.tier === o.tier && x.o.replicas === o.replicas) : undefined;
    if (!same) out.push({ o, name: KIND_LABEL[o.kind] ?? o.kind });
    else if (o.kind !== "cheapest") same.name = `${same.name} or ${(KIND_LABEL[o.kind] ?? o.kind).toLowerCase()}`;
  }
  return out;
}

function ScaleSection({ arch }: { arch: Architecture }) {
  const sel = useStore((s) => s.selection);
  const selId = sel?.kind === "node" ? sel.id : null;
  const result = useStore((s) => s.result);
  // only parts with a size to change, busiest first: a gateway or a queue scales by itself, so all its options say "no change"
  const parts = useMemo(() => {
    const load = new Map(result.nodes.map((n) => [n.nodeId, n.utilisation?.value ?? 0]));
    return arch.nodes.filter((n) => { const t = getType(n.type); return !!t && (t.maxReplicas > 1 || t.tiers.length > 1); })
      .sort((a, b) => (load.get(b.id) ?? 0) - (load.get(a.id) ?? 0));
  }, [arch, result]);
  const [picked, setNodeId] = useState<string>("");
  useEffect(() => { if (selId) setNodeId(selId); }, [selId]);
  const nodeId = parts.some((n) => n.id === picked) ? picked : parts[0]?.id ?? "";
  const [level, setLevel] = useState<Level>(3);
  const [out, setOut] = useState<{ arch: Architecture; level: Level; nodeId: string; now: EngineResult; today: EngineResult; options: ScaleOption[] } | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const valid = nodeId !== "";
  const run = async () => {
    setBusy(true); setErr(null); setApplied(null);
    try { const r = await inBackground("resize", "resize", atLevel(arch, level), nodeId); setOut({ arch, level, nodeId, now: result, ...r }); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(false); }
  };
  const nr = (r: EngineResult) => r.nodes.find((n) => n.nodeId === out?.nodeId);
  const feasible = out?.options.filter((o) => o.feasible && o.nodeCostDelta !== null) ?? [];
  /** the change against today's size at the same traffic, billed the same way: for the part, and so for the design */
  const delta = (o: ScaleOption) => o.nodeCostDelta;
  const several = new Set(feasible.map((o) => `${o.tier} ${o.replicas}`)).size > 1;
  const cheapest = feasible.length ? feasible.reduce((a, b) => (a.nodeCostDelta! <= b.nodeCostDelta! ? a : b)) : null;
  return (
    <Block>
      <Muted>Choose a component and a traffic level to compare a larger instance with more replicas.</Muted>
      <div className="mt-3 space-y-2.5">
        <Select ariaLabel="Component" className="w-full" value={valid ? nodeId : ""} onChange={setNodeId} options={valid ? parts.map((n) => ({ value: n.id, label: n.label ?? n.id })) : [{ value: "", label: "No component here has a size to change" }]} />
        <div className="flex items-center justify-between gap-2">
          <Segmented<string> size="xs" value={String(level)} onChange={(v) => setLevel(Number(v) as Level)} options={LEVEL_OPTS} />
          <Button size="xs" variant="primary" disabled={!valid || busy} onClick={run}>Compare</Button>
        </div>
        {busy && <Spinner />}
      </div>
      <Stale show={!!out && out.arch !== arch} />
      {err && <div className="mt-2"><ErrorNote>{err}</ErrorNote></div>}
      {applied && <Applied text={applied} />}
      {out && (() => {
        const today = nr(out.today), now = nr(out.now);
        const broken = out.options.find((o) => o.feasible && o.run.result.verdict !== "FEASIBLE")?.run.result;
        // the part copes at its current size: three identical "no change" cards would say less than one sentence
        if (today && out.options.length > 0 && out.options.every((o) => o.feasible && o.tier === today.tierId && o.replicas === today.replicas)) {
          return (
            <p className="mt-4 rounded-lg bg-emerald-50 px-3 py-2.5 text-[13px] leading-relaxed text-emerald-950">
              <b className="font-semibold">No resize needed.</b> {today.label} is within its limits{out.level ? ` at ${out.level}× normal traffic` : ""} as it is: {tierLabel(today.tierId)} × {today.replicas}{today.utilisation && <>, <Num pv={today.utilisation} /> used</>}. Choose a higher level to find its limit.
            </p>
          );
        }
        return (
          <div className="mt-4">
            <div className="mb-2 text-xs text-slate-600">Today: <span className="text-slate-800">{today ? `${tierLabel(today.tierId)} × ${today.replicas}` : "–"}</span>, <Num pv={now?.monthlyCost} /></div>
            {broken && <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900"><b className="font-semibold">Resizing this component is not enough{out.level ? ` at ${out.level}×` : ""}.</b> {overloadedRun(broken) && fullest(broken) ? <>{fullest(broken).label} is then the busiest component, at <Num pv={fullest(broken).utilisation} format="short" />.</> : failsText(broken)} Use <b className="font-semibold">Traffic growth</b> to resize every component that needs it.</p>}
            <div className="grid grid-cols-2 gap-2">
              {distinct(out.options).map(({ o, name }) => {
                const n = nr(o.run.result);
                return (
                  <Card key={o.kind} className={`!p-3 ${o === cheapest ? "border-indigo-200 bg-indigo-50/40" : ""}`}>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[13px] font-semibold text-slate-900">{name}</span>
                      {several && cheapest && o.feasible && o.tier === cheapest.tier && o.replicas === cheapest.replicas && <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">Cheaper</span>}
                    </div>
                    {o.feasible ? (
                      <>
                        <div className="mt-1 text-xs text-slate-600">{tierLabel(o.tier)} × {o.replicas}</div>
                        <div className="mt-2 text-sm">{<Delta value={delta(o)} text={delta(o) === null ? "–" : signed(delta(o), "usd_per_month")} />}</div>
                        <div className="text-[11px] tabular-nums text-slate-600">{out.level ? `against today's size at ${out.level}×` : "against today's size"}</div>
                        <div className="mt-1.5 text-[11px] tabular-nums text-slate-600">Whole design: <Num pv={o.run.result.monthlyCost} />, {o.run.result.latency.mean.value !== null ? <Num pv={o.run.result.latency.mean} /> : <span className="text-rose-700">overloaded elsewhere</span>}</div>
                        {n?.utilisation && <><Meter value={(n.utilisation.value ?? 0) / 100} className="mt-2" /><div className="mt-1 text-[11px] text-slate-600"><Num pv={n.utilisation} /> used</div></>}
                        <Button size="xs" className="mt-2.5 w-full justify-center" onClick={() => { applyDesign(o.run.architecture); setApplied(`${today?.label ?? "The component"} is now ${tierLabel(o.tier)} × ${o.replicas}${out.level ? `, and the peak is ${out.level}× normal traffic` : ""}.`); setOut(null); }}>Use this</Button>
                      </>
                    ) : (
                      <p className="mt-1.5 text-xs leading-relaxed text-rose-700">{o.limit ?? "Not possible at this traffic."}</p>
                    )}
                  </Card>
                );
              })}
            </div>
            {out.level > 0 && billedLess(out.now, out.today) && <Muted className="mt-2">At {out.level}×, replicas that only the peak needs are billed for peak hours alone, which makes today's sizes <Num pv={out.today.monthlyCost} />. With every replica on all month, as today, they stay at <Num pv={out.today.costAlways} />.</Muted>}
            <div className="mt-3 border-t border-slate-200 pt-1">
              <Disclosure label="Full comparison">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead><tr className="text-left text-[11px] text-slate-600">{["", "Component cost", "Latency", "Health", "Whole design"].map((h) => <th key={h} className="py-1 pr-2 font-medium last:pr-0">{h}</th>)}</tr></thead>
                    <tbody>
                      {[{ name: "Today", part: now, verdict: out.now.verdict, ok: true },
                        ...(out.level ? [{ name: `Same size at ${out.level}×`, part: today, verdict: out.today.verdict, ok: true }] : []),
                        ...out.options.map((o) => ({ name: KIND_LABEL[o.kind] ?? o.kind, part: o.feasible ? nr(o.run.result) : undefined, verdict: o.run.result.verdict, ok: o.feasible }))].map((x) => (
                        <tr key={x.name} className="border-t border-slate-200">
                          <td className="py-1.5 pr-2 text-slate-600">{x.name}</td>
                          {x.ok ? <>
                            <td className="pr-2"><Num pv={x.part?.monthlyCost} /></td>
                            <td className="pr-2"><Num pv={x.part?.latency} /></td>
                            <td className="pr-2"><HealthDot n={x.part} /></td>
                            <td className={`font-medium ${x.verdict === "FEASIBLE" ? "text-emerald-700" : "text-rose-700"}`} title={x.verdict}>{VERDICT_WORD[x.verdict]}</td>
                          </> : <td colSpan={4} className="text-slate-600">not possible at this traffic</td>}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Disclosure>
            </div>
          </div>
        );
      })()}
    </Block>
  );
}

// ---------------------------------------------------------------- swap / queue
function mutationLabel(m: Mutation, arch: Architecture): string {
  return describeChange(m, arch);
}

/** The part a change is about: the one it replaces, removes, or puts something in front of. */
function mutationPart(m: Mutation): string {
  return m.kind === "insert_cache" ? m.before : m.kind === "insert_queue" ? m.edge.split("~")[1] : "node" in m ? (m.node as string) : "";
}

const ATTRS: (keyof Attributes)[] = ["consistency", "ops_effort", "cold_start", "schema_rigidity", "vendor_lock_in"];

function profileSides(m: Mutation, arch: Architecture): { title: string; type: string }[] {
  const typeOf = (id: string) => arch.nodes.find((n) => n.id === id)?.type ?? "";
  switch (m.kind) {
    case "swap_type": return [{ title: "Today", type: typeOf(m.node) }, { title: "After", type: m.toType }];
    case "insert_queue": { const v = m.edge.split("~")[1]; return [{ title: "Direct call", type: typeOf(v) }, { title: "Queue added", type: insertType("queue").id }]; }
    case "insert_cache": return [{ title: "Today", type: typeOf(m.before) }, { title: "Cache added", type: insertType("cache").id }];
    case "bypass_node": return [{ title: "Removed", type: typeOf(m.node) }];
    default: return [];
  }
}

export function scenarioRequests(m: Mutation, level: Level, arch: Architecture): ScenarioRequest[] {
  const s: ScenarioStep[] = level ? [{ kind: "surge", level }] : [];
  return [
    { label: level ? `As is, ${level}× surge` : "As is", steps: s, sizing: "repair" },
    { label: mutationLabel(m, arch), steps: [...s, { kind: "mutation", id: mutationId(m) }], sizing: "repair" },
  ];
}

function SwapSection({ arch }: { arch: Architecture }) {
  const [level, setLevel] = useState<Level>(0);
  const muts = useMemo(() => { try { return listMutations(arch); } catch { return []; } }, [arch]);
  const [mid, setMid] = useState("");
  // a big design has dozens of possible changes: pick the part first, then the change
  const sel = useStore((s) => s.selection);
  const [part, setPart] = useState("");
  const byPart = muts.length > 12;
  const partIds = useMemo(() => [...new Set(muts.map(mutationPart))].filter((id) => arch.nodes.some((n) => n.id === id)), [muts, arch]);
  const selId = sel?.kind === "node" ? sel.id : "";
  useEffect(() => { if (selId) setPart(selId); }, [selId]);
  const partNow = partIds.includes(part) ? part : partIds[0] ?? "";
  const offered = byPart ? muts.filter((x) => mutationPart(x) === partNow) : muts;
  const m = offered.find((x) => mutationId(x) === mid) ?? offered[0];
  const [out, setOut] = useState<{ arch: Architecture; level: Level; m: Mutation; r: ReturnType<typeof swapScenario> } | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const server = useStore((s) => s.server);
  const run = async () => {
    if (!m) return;
    setBusy(true); setErr(null); setApplied(null);
    try { const base = atLevel(arch, level); setOut({ arch, level, m, r: await inBackground("swap", "swap", base, m) }); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(false); }
  };
  const report = async () => {
    if (!out) return;
    setReportBusy(true); setErr(null);
    try {
      const rep = await api.report(arch, scenarioRequests(out.m, out.level, arch));
      setState({ report: rep, tab: "ai", aiTab: "report" });
    } catch (e) { setErr(`Decision report: ${errorText(e)}`); }
    finally { setReportBusy(false); }
  };
  const r = out?.r;
  const cmp = r?.cmp;
  const queueNodes = r ? r.run.result.nodes.filter((n) => n.backlog || n.drainMinutes || n.lag) : [];
  const change = out ? describeChange(out.m, out.arch) : "";
  const sides = out ? profileSides(out.m, out.arch) : [];
  const nodeLabel = (id: string) => out?.arch.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <Block>
      <Muted>Try another component type, add a cache, or queue writes. The changed component is sized for its load, and so is any other component that would go over capacity.</Muted>
      {muts.length === 0 ? <Muted className="mt-3">No change can be made to this design.</Muted> : (
        <div className="mt-3 space-y-2.5">
          {byPart && <Select ariaLabel="Component" className="w-full" value={partNow} onChange={setPart} options={partIds.map((id) => ({ value: id, label: `Component: ${arch.nodes.find((n) => n.id === id)?.label ?? id}` }))} />}
          <Select ariaLabel="Change" className="w-full" value={m ? mutationId(m) : ""} onChange={setMid} options={offered.map((x) => ({ value: mutationId(x), label: mutationLabel(x, arch) }))} />
          {m && mutationLabel(m, arch).length > 42 && <Muted className="!mt-1">{mutationLabel(m, arch)}</Muted>}
          <div className="flex items-center justify-between gap-2">
            <Segmented<string> size="xs" value={String(level)} onChange={(v) => setLevel(Number(v) as Level)} options={LEVEL_OPTS} />
            <Button size="xs" variant="primary" disabled={!m || busy} onClick={run}>Run</Button>
          </div>
          {busy && <Spinner />}
        </div>
      )}
      <Stale show={!!out && out.arch !== arch} />
      {err && <div className="mt-2"><ErrorNote>{err}</ErrorNote></div>}
      {applied && <Applied text={applied} />}
      {r && cmp && out && (
        <div className="mt-4">
          <div className="text-[13px] font-medium text-slate-900">{change}{out.level ? `, at ${out.level}× normal traffic` : ""}</div>
          {r.run.error && <div className="mt-2"><ErrorNote>{r.run.error}</ErrorNote></div>}
          <p className="mt-1 text-xs text-slate-600">Compared with your design as it is{out.level ? `, at the same ${out.level}× traffic` : ""}.{r.others ? " Other components were resized only where they went over capacity." : ""}</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Card className="!p-2.5"><div className="text-[11px] text-slate-600">Cost</div><div className="mt-1 text-xs text-slate-600"><Num pv={cmp.cost.a} /> → <b className="font-semibold text-slate-900"><Num pv={cmp.cost.b} /></b></div><div className="mt-0.5 text-xs"><Delta value={cmp.cost.delta.value} text={signed(cmp.cost.delta.value, "usd_per_month")} />{cmp.cost.deltaPct.value !== null && cmp.cost.delta.value !== 0 && <span className="text-slate-600"> ({signed(cmp.cost.deltaPct.value, "percent")})</span>}</div></Card>
            <Card className="!p-2.5"><div className="text-[11px] text-slate-600">Latency</div><div className="mt-1 text-xs text-slate-600"><Num pv={cmp.latency.a} /> → <b className="font-semibold text-slate-900"><Num pv={cmp.latency.b} /></b></div><div className="mt-0.5 text-xs"><Delta value={cmp.latency.delta.value} text={(cmp.latency.delta.state ?? "OK") === "OK" ? signed(cmp.latency.delta.value, "ms") : cmp.latency.b.value !== null ? "no longer overloaded" : cmp.latency.a.value !== null ? "now overloaded" : "still overloaded"} /></div></Card>
          </div>
          <div className="mt-2 flex items-center gap-2 text-xs text-slate-600"><VerdictBadge verdict={cmp.b.verdict} />{cmp.verdictChanged ? <>{cmp.b.verdict === "INFEASIBLE" && `${failsText(r.run.result)} `}It {VERDICT_WORD[cmp.a.verdict].toLowerCase()} without the change.</> : <>It {VERDICT_WORD[cmp.a.verdict].toLowerCase()} without the change too.</>}</div>
          {r.kept && r.kept.verdict === "FEASIBLE" && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-700">Without the change: keeping today's components and only resizing them would cost <b className="font-semibold text-slate-900"><Num pv={r.kept.monthlyCost} /></b> and pass every check.</p>}
          {r.fitted && <div data-testid="fitted" className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-700">With the change it misses {missedLimits(r.run.result, r.run.architecture)}. Giving every component its lowest-cost size that is within its limits, including those with spare capacity today, brings it to <b className="font-semibold text-slate-900"><Num pv={r.fitted.result.monthlyCost} /></b> and passes every check. <button className="font-medium text-indigo-700 hover:underline" onClick={() => { const f = r.fitted!; setApplied(`${change}, with every component at its lowest-cost size that is within its limits: it costs ${money(f.result.monthlyCost.value, true)}.`); setOut(null); applyDesign(f.architecture); }}>Use that design</button></div>}
          {r.run.result.verdict === "INFEASIBLE" && r.run.result.nodes.some((n) => n.health === "critical") && <p className="mt-2 text-xs leading-relaxed text-rose-800">Still over capacity: {r.run.result.nodes.filter((n) => n.health === "critical").map((n) => n.label).join(", ")}. No size of these components carries this traffic.</p>}
          {cmp.healthChanges.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {cmp.healthChanges.map((h) => (
                <span key={h.nodeId} className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-[11px]">
                  {nodeLabel(h.nodeId)}: <span className={healthStyle(h.from).text}>{healthStyle(h.from).label}</span> → <span className={`font-semibold ${healthStyle(h.to).text}`}>{healthStyle(h.to).label}</span>
                </span>
              ))}
            </div>
          )}
          <Actions>
            <Button size="xs" variant={cmp.b.verdict === "INFEASIBLE" && cmp.a.verdict === "FEASIBLE" ? "secondary" : "primary"} onClick={() => { setApplied(`${change}: the design has the change now${out.level ? `, with its peak set to ${out.level}× normal traffic` : ""}, and costs ${money(r.run.result.monthlyCost.value, true)}.`); setOut(null); applyDesign(r.run.architecture); }}>Use this</Button>
            <Button size="xs" onClick={() => setState({ overlay: { label: r.label, result: r.run.result, arch: r.run.architecture } })}>View on canvas</Button>
            <Button size="xs" variant="ghost" onClick={() => sendToCompare(r.label, r.run.architecture)}>Compare</Button>
            <Button size="xs" variant="ghost" disabled={reportBusy || server.status !== "online"} onClick={report} title={server.status !== "online" ? "Needs the SystemCraft server" : undefined}>Decision report</Button>
            {reportBusy && <Spinner label="Writing the report…" />}
          </Actions>
          <div className="mt-3 border-t border-slate-200 pt-1">
            <Disclosure label="Before and after">
              <ul className="space-y-1.5 text-xs">
                {([
                  ["Total cost", cmp.cost.a, cmp.cost.b],
                  ["Latency", cmp.latency.a, cmp.latency.b],
                  ["Average request", cmp.a.latency.expected, cmp.b.latency.expected],
                  ["Busiest component", fullest(cmp.a)?.utilisation, fullest(cmp.b)?.utilisation],
                ] as const).map(([k, a, b]) => (
                  <li key={k} className="flex items-center justify-between gap-2"><span className="text-slate-600">{k}</span><span className="tabular-nums"><Num pv={a} /> <span className="text-slate-300">→</span> <Num pv={b} /></span></li>
                ))}
              </ul>
            </Disclosure>
            {queueNodes.length > 0 && (
              <Disclosure label="Backlog, and how fast it clears" count={queueNodes.length}>
                <ul className="space-y-1.5 text-xs">
                  {queueNodes.map((n) => (
                    <li key={n.nodeId}><div className="font-medium text-slate-800">{n.label}</div><div className="text-slate-600">peak backlog <Num pv={n.backlog} /> · drains in <Num pv={n.drainMinutes} /> · lag <Num pv={n.lag} /></div></li>
                  ))}
                </ul>
              </Disclosure>
            )}
            {sides.length > 0 && (
              <Disclosure label="Differences by component">
                <ul className="space-y-1 text-xs">
                  <li className="grid grid-cols-[1fr_repeat(2,minmax(0,1fr))] gap-2 text-slate-600">{[<span key="h" />, ...sides.map((s) => <span key={s.title}>{s.title}: {getType(s.type)?.label ?? s.type}</span>)]}</li>
                  {ATTRS.map((a) => {
                    const differs = sides.length === 2 && getType(sides[0].type)?.attributes[a] !== getType(sides[1].type)?.attributes[a];
                    return (
                      <li key={a} className="grid grid-cols-[1fr_repeat(2,minmax(0,1fr))] gap-2">
                        <span className="capitalize text-slate-600">{a.replace(/_/g, " ")}</span>
                        {sides.map((s) => <span key={s.title} className={differs ? "font-semibold text-slate-900" : "text-slate-600"}>{getType(s.type)?.attributes[a]?.replace(/_/g, " ") ?? "–"}</span>)}
                      </li>
                    );
                  })}
                </ul>
              </Disclosure>
            )}
            {r.run.mutations.length > 1 && <Muted className="mt-1">Resized afterwards: {r.run.mutations.slice(1).map((x) => describeChange(x, r.run.architecture)).join("; ")}</Muted>}
          </div>
        </div>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------- failure
/** One replica of each component is lost in turn; the engine's own reliability pass says what follows. */
function FailureSection({ arch }: { arch: Architecture }) {
  const [out, setOut] = useState<{ arch: Architecture; r: EngineResult } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setErr(null);
    inBackground("failure", "failure", arch).then((r) => { if (live) setOut({ arch, r }); }, (e) => { if (live) setErr(errorText(e)); });
    return () => { live = false; };
  }, [arch]);
  if (err) return <Block><ErrorNote>{err}</ErrorNote></Block>;
  if (!out) return <Block><Spinner label="Trying the loss of each component…" /></Block>;
  const rows = failureRows(out.arch, out.r), stops = rows.filter((x) => x.effect === "stops" || x.effect === "fails"), untried = rows.some((x) => x.effect === "untried");
  return (
    <Block className={out.arch !== arch ? "opacity-50" : ""}>
      <p className="text-[13px] leading-relaxed text-slate-800">{stops.length
        ? <><b>{untried && "At least "}{stops.length} of {rows.length} components</b> cannot lose a replica without the design failing a check at peak traffic.</>
        : <>The design still passes at peak traffic after any one replica is lost.</>}</p>
      <Muted className="mt-1">This tries the loss of one replica at a time. It does not cover the loss of a whole zone or region.</Muted>
      <ul className="mt-3 divide-y divide-slate-200" aria-label="Components">
        {rows.map(({ id, label, effect, text, grow }) => (
          <li key={id} className="py-2.5 text-[13px]" data-testid={`loss-${effect}`}>
            <div className="flex items-start justify-between gap-2">
              <button className="min-w-0 text-left font-medium text-slate-900 hover:text-indigo-700" onClick={() => reveal(id)}>{label}</button>
              <span className={`shrink-0 text-xs font-medium ${effect === "none" ? "text-emerald-700" : effect === "untried" ? "text-slate-600" : "text-rose-700"}`}>{EFFECT[effect]}</span>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{text}</p>
            {grow && <Button size="xs" className="mt-1.5" onClick={() => updateNode(id, (n) => { n.tier.replicas += 1; })}>Add a replica</Button>}
          </li>
        ))}
      </ul>
    </Block>
  );
}

const EFFECT = { none: "Keeps working", stops: "Stops", fails: "Fails a check", untried: "Not tried" };
export interface FailureRow { id: string; label: string; effect: keyof typeof EFFECT; text: string; /** one more replica can be added */ grow: boolean }
export function failureRows(arch: Architecture, r: EngineResult): FailureRow[] {
  const { fragileNodeIds = [], spofNodeIds, resilienceNotes } = r.reliability;
  const rank = { stops: 0, fails: 1, untried: 2, none: 3 };
  // on a large design the engine stops after a number of failures, and adds a note that says so
  const cut = fragileNodeIds.length > 0 && resilienceNotes.length > fragileNodeIds.length;
  return arch.nodes.map((n): FailureRow => {
    const t = getType(n.type), res = r.nodes.find((x) => x.nodeId === n.id), at = fragileNodeIds.indexOf(n.id), label = n.label || n.id;
    const row = (effect: FailureRow["effect"], text: string): FailureRow => ({ id: n.id, label, effect, text, grow: (effect === "stops" || effect === "fails") && !!t && n.tier.replicas < t.maxReplicas });
    if (at >= 0) return spofNodeIds.includes(n.id)
      ? row("stops", "It has one replica and no standby, so requests that need it fail until it is back.")
      // the engine's sentence starts with the component's name, which stands above it
      : row("fails", tail(resilienceNotes[at]));
    if (!t || t.capacity === "elastic" || t.managedRedundancy) return row("none", "AWS runs spare capacity for this service.");
    if (!res?.totalRps.value) return row("none", "No request reaches it.");
    if ((res.replicas ?? n.tier.replicas) === 1) return row("none", "Its standby takes over.");
    if (cut) return row("untried", "The design is large, so the check stopped once enough failures were found. Fix those first.");
    return row("none", `The other ${res.replicas - 1 === 1 ? "replica carries" : `${res.replicas - 1} replicas carry`} the load.`);
  }).sort((a, b) => rank[a.effect] - rank[b.effect]);
}
const tail = (note: string | undefined): string => { const t = (note ?? "").replace(/^.*? fails a check: /, ""); return t ? t[0].toUpperCase() + t.slice(1) : "The rest is over capacity or too slow."; };
