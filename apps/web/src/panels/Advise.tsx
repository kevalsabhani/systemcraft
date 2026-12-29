// Advice on the design: a review of a system that already runs, and what a fixed budget buys. Every figure comes from
// the engine (reviewDesign, planBudget). Files are read in the browser and never sent to the server.
import { TOOL } from "../names";
import { useDeferredValue, useEffect, useState } from "react";
import { applyFix, type BudgetLevel, type BudgetPlan, type Finding, type FindingArea, type Level, type Review } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import { errorText } from "../api";
import { inBackground, Replaced, stopBackground } from "../background";
import { applyDesign, currentObserved, select, setState, settleObserved, toast, useStore } from "../store";
import { Badge, Button, ErrorNote, NumInput, Spinner, Toggle } from "../components/ui";
import { Block, Card, Delta, Disclosure, Muted, Segmented, Task, TaskList } from "../components/kit";
import { money, signed } from "../format";
import { importMetrics, readText } from "./Import";

/** Optimize: three ways to a better design, then one at a time. */
export function AdvisePanel() {
  const tool = useStore((s) => s.improve);
  const empty = useStore((s) => s.arch.nodes.length === 0);
  if (tool === "review") return <div className="pb-4"><ReviewSection empty={empty} /></div>;
  if (tool === "budget") return <div className="pb-4">{empty ? <Block><Muted>Add components first, or open a design. The budget plan sizes what is on the canvas.</Muted></Block> : <BudgetSection />}</div>;
  return (
    <TaskList intro="Find a better design. You see the result and its cost before anything changes.">
      <Task title={TOOL.architect} text="Tries other sizes and component types, and finds the lowest cost that passes every check." onOpen={() => setState({ tab: "ai", aiTab: "architect" })} />
      <Task title={TOOL.budget} text="Finds the most reliable design within a budget, and the traffic it handles." onOpen={() => setState({ improve: "budget" })} />
      <Task title={TOOL.review} text="Lists what to fix in a running system, most serious first." onOpen={() => setState({ improve: "review" })} />
    </TaskList>
  );
}

// ---------------------------------------------------------------- review
const TONE: Record<Level, "red" | "amber" | "slate"> = { high: "red", medium: "amber", low: "slate" };
const LEVEL: Record<Level, string> = { high: "High", medium: "Medium", low: "Low" };
const AREAS: { value: FindingArea | "all"; label: string }[] = [{ value: "all", label: "All" }, { value: "reliability", label: "Reliability" }, { value: "performance", label: "Performance" }, { value: "security", label: "Security" }, { value: "cost", label: "Cost" }];

function Cost({ f }: { f: Finding }) {
  if (f.effect) return Math.abs(f.effect.costDelta) < 0.005 ? <span className="text-slate-600">same cost</span> : <Delta value={f.effect.costDelta} text={`${signed(f.effect.costDelta, "usd")}/mo`} />;
  return f.estimatedSaving ? <span className="font-medium text-emerald-700">about −{money(f.estimatedSaving)}/mo</span> : null;
}

function FindingCard({ f, onApply }: { f: Finding; onApply: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-xl border border-slate-200 bg-white/70">
      <button type="button" className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Badge tone={TONE[f.severity]} className="mt-px shrink-0">{LEVEL[f.severity]}</Badge>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium leading-snug text-slate-900">{f.title}</span>
          <span className="mt-0.5 block text-xs tabular-nums"><Cost f={f} /></span>
        </span>
        <svg width="12" height="12" viewBox="0 0 12 12" className={`mt-1 shrink-0 text-slate-600 transition-transform ${open ? "rotate-90" : ""}`} aria-hidden><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="space-y-2 border-t border-slate-200/60 px-3 pb-3 pt-2 text-xs leading-relaxed text-slate-700">
          <p>{f.evidence}</p>
          <p><b className="font-semibold text-slate-900">Action:</b> {f.action}</p>
          {f.effect && f.effect.latencyDelta !== null && Math.abs(f.effect.latencyDelta) >= 0.01 && <p>Requests would take <Delta value={f.effect.latencyDelta} text={signed(f.effect.latencyDelta, "ms")} /> on the slowest path.</p>}
          <p className="text-slate-600">{f.basis === "measured" ? "Based on your measurements." : "Calculated from the design."} Effort: {f.effort}. <a className="font-medium text-indigo-700 hover:underline" href={f.source.url} target="_blank" rel="noreferrer">{f.source.source}</a></p>
          <div className="flex flex-wrap gap-2 pt-0.5">
            {f.fix && f.rule !== "idle" && <Button size="xs" variant="primary" onClick={onApply}>Make this change</Button>}
            {f.nodeIds.length > 0 && <Button size="xs" onClick={() => { select({ kind: "node", id: f.nodeIds[0] }); }}>Open the component</Button>}
          </div>
        </div>
      )}
    </li>
  );
}

function FileButton({ label, onError }: { label: string; onError: (m: string | null) => void }) {
  return (
    <label className="inline-flex shrink-0 cursor-pointer items-center whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 focus-within:ring-2 focus-within:ring-indigo-300 hover:bg-slate-50">
      {label}<input type="file" className="sr-only" accept=".csv,.json,text/csv,application/json" onChange={(e) => {
        const file = e.target.files?.[0]; e.target.value = "";
        if (file) { onError(null); void readText(file).then((t) => importMetrics(file.name, t)).catch((x) => onError(errorText(x))); }
      }} />
    </label>
  );
}

function HowTo({ parts }: { parts: string[] }) {
  return (
    <Disclosure label="Import your running system" defaultOpen={parts.length === 0}>
      <ol className="list-decimal space-y-2 pl-4 text-xs leading-relaxed text-slate-700">
        <li><b className="font-semibold">From AWS:</b> run <code className="inline-block whitespace-nowrap rounded bg-slate-100 px-1">systemcraft export-aws -o aws.json</code> with a read-only login, look through the file, then open it with <b className="font-semibold">Import</b> under My designs. It lists your components and two weeks of their metrics. It reads no stored data and no secrets.</li>
        <li><b className="font-semibold">From code:</b> import a Terraform plan or a Compose file, then add metrics here.</li>
        <li><b className="font-semibold">By hand:</b> draw it, then add metrics as CSV with the columns <code>time,node,metric,value</code>. The metrics are <code>rps</code>, <code>cpu</code>, <code>memory</code>, <code>latency</code>, <code>hit_rate</code> and <code>errors</code>.{parts.length > 0 && <> The components here are {parts.slice(0, 12).map((p, i) => <span key={p}>{i > 0 && ", "}<code>{p}</code></span>)}.</>}</li>
      </ol>
      <Muted className="mt-2">Files stay in your browser. To set each component's capacity from the same metrics, use <button type="button" className="font-medium text-indigo-700 hover:underline" onClick={() => setState({ calibrating: true })}>Calibrate from metrics</button>.</Muted>
    </Disclosure>
  );
}

function ReviewSection({ empty }: { empty: boolean }) {
  const live = useStore((s) => s.arch), observed = useStore((s) => s.observed);
  const arch = useDeferredValue(live);
  const [area, setArea] = useState<FindingArea | "all">("all");
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<{ arch: Architecture; r: Review } | null>(null);
  const [secs, setSecs] = useState(0), [again, setAgain] = useState(0);
  const r = found?.r ?? null, stale = found?.arch !== arch;
  useEffect(() => {
    if (!arch.nodes.length) { setFound(null); return; }
    let live = true;
    setError(null);
    inBackground("review", "review", arch, currentObserved(arch, observed)).then((x) => { if (live) { setFound({ arch, r: x }); setError(null); } }, (e) => { if (live && !(e instanceof Replaced)) setError(errorText(e)); });
    return () => { live = false; };
  }, [arch, observed, again]);
  // a large design takes a while: how long it has been at it
  const waiting = !empty && !r && !error;
  useEffect(() => { if (!waiting) return; setSecs(0); const from = Date.now(), t = setInterval(() => setSecs(Math.round((Date.now() - from) / 1000)), 1000); return () => clearInterval(t); }, [waiting]);
  const use = (a: Architecture | null, said: string) => { if (!a) { toast("That change no longer fits the design.", "error"); return; } applyDesign(a); settleObserved(); toast(said); };
  if (!empty && !r) return <Block>{error ? <><ErrorNote>{error}</ErrorNote><Button size="xs" className="mt-2" onClick={() => setAgain((k) => k + 1)}>Check again</Button></> : <span className="flex items-center gap-2"><Spinner label={`Checking the design, and each change that could help… ${secs} s`} /><Button size="xs" variant="ghost" onClick={() => stopBackground("review")}>Stop</Button></span>}</Block>;
  if (empty || !r) return <Block><HowTo parts={[]} />{error && <ErrorNote>{error}</ErrorNote>}</Block>;
  const shown = r.findings.filter((f) => area === "all" || f.area === area);
  const now = r.result.monthlyCost.value ?? 0, then = r.together?.result.monthlyCost.value ?? now;
  return (
    <>
      <Block>
        <div className="flex items-center justify-between gap-2">
          <Muted>{r.measuredParts ? <>Judged on measurements of {r.measuredParts} {r.measuredParts === 1 ? "component" : "components"}, from {observed?.from}.</> : "No measurements yet, so sizes are judged on assumed capacities."}</Muted>
          <FileButton label="Add metrics" onError={setError} />
        </div>
        {error && <div className="mt-2"><ErrorNote>{error}</ErrorNote></div>}
        <HowTo parts={arch.nodes.map((n) => n.id)} />
      </Block>
      {r.result.verdict === "INVALID" ? <Block><ErrorNote>{r.notes.join(" ")}</ErrorNote></Block> : (
        <Block className={`!pt-0 ${stale ? "pointer-events-none opacity-50" : ""}`}>
          {stale && <Muted className="mb-2">Checking the design again…</Muted>}
          {r.together && (
            <Card className="mb-3">
              <div className="text-xs text-slate-600">With the {r.together.applied.length} safe {r.together.applied.length === 1 ? "fix" : "fixes"} made together</div>
              <div className="mt-1 flex items-baseline gap-2 text-lg font-semibold tabular-nums text-slate-900">{money(now)} <span className="text-slate-600">→</span> {money(then)} <span className="text-xs font-normal text-slate-600">a month</span></div>
              <Muted className="mt-1">Fixes for reliability can cost money, and savings overlap, so this is not the sum of the list.{(arch.profile ?? "standard") !== "production" && <> A review uses real AWS charges, with logs, data sent out and standby replicas. The top bar uses this design's own price profile, which leaves those out.</>}</Muted>
              <Button size="xs" variant="primary" className="mt-2" onClick={() => use(r.together!.architecture, `${r.together!.applied.length} fixes made. Undo brings the old design back.`)}>Make the safe fixes</Button>
            </Card>
          )}
          <Segmented size="xs" value={area} onChange={setArea} options={AREAS.filter((a) => a.value === "all" || r.findings.some((f) => f.area === a.value)).map((a) => ({ value: a.value, label: `${a.label} ${a.value === "all" ? r.findings.length : r.findings.filter((f) => f.area === a.value).length}` }))} />
          {shown.length ? <ul className="mt-2.5 space-y-2" aria-label="Findings">{shown.map((f) => <FindingCard key={f.id} f={f} onApply={() => use(applyFix(r.architecture, f.fix!), "Changed. Undo brings the old design back.")} />)}</ul> : <p className="mt-3 text-[13px] text-slate-700">Nothing to fix was found.</p>}
          {r.notes.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-600">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        </Block>
      )}
    </>
  );
}

// ---------------------------------------------------------------- budget
const minutes = (m: number) => (m >= 90 ? `${(m / 60).toFixed(1)} hours` : m >= 1 ? `${Math.round(m)} min` : "under 1 min");

function LevelCard({ l, best, onUse }: { l: BudgetLevel; best: boolean; onUse: () => void }) {
  return (
    <li className={`rounded-xl border p-3 ${best ? "border-indigo-300 bg-indigo-50/50" : "border-slate-200 bg-white/70"}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold text-slate-900">{l.name}{best && <Badge tone="blue" className="ml-2">Recommended</Badge>}</span>
        <Badge tone={l.fits === "yes" ? "green" : l.fits === "committed" ? "amber" : "red"}>{l.cost === null ? "No design passes" : l.fits === "yes" ? "Fits" : l.fits === "committed" ? "Fits with a 1-year commitment" : "Over budget"}</Badge>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-slate-600">{l.meaning}</p>
      {l.cost !== null && (
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs tabular-nums">
          <dt className="text-slate-600">Cost a month</dt><dd className="text-right font-semibold text-slate-900">{money(l.cost)}</dd>
          {l.committedCost !== null && <><dt className="text-slate-600">With a 1-year commitment</dt><dd className="text-right text-slate-900">{money(l.committedCost)}</dd></>}
          {l.architecture?.profile === "production" && <><dt className="text-slate-600">Possible downtime</dt><dd className="text-right text-slate-900" title="From the availability AWS commits to for each component">up to {minutes(l.downMinutes!)} a month</dd></>}
        </dl>
      )}
      {l.changes.length > 0 && <p className="mt-1.5 text-xs text-slate-600">Changes: {l.changes.join("; ")}.</p>}
      {l.architecture && <Button size="xs" variant={best ? "primary" : "secondary"} className="mt-2" onClick={onUse}>Use this design</Button>}
    </li>
  );
}

function BudgetSection() {
  const arch = useStore((s) => s.arch);
  const [budget, setBudget] = useState<number | undefined>(arch.constraints.budgetMonthlyUSD ?? undefined);
  const [swaps, setSwaps] = useState(false);
  const own = (arch.profile ?? "standard") !== "production";
  const [everything, setEverything] = useState(true);
  const [plan, setPlan] = useState<{ arch: Architecture; p: BudgetPlan } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!budget) return;
    setBusy(true); setError(null);
    try { setPlan({ arch, p: await inBackground("budget", "budget", own && everything ? { ...arch, profile: "production" } : arch, budget, swaps) }); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const use = (l: BudgetLevel) => { applyDesign(l.architecture!); settleObserved(); toast(`Now on the ${l.name} design. Undo brings the old one back.`); setPlan(null); setState({ tab: "results" }); };
  const p = plan?.p, best = p?.levels.find((l) => l.id === p.recommended), next = p?.levels.find((l) => l.fits !== "yes" && l.cost !== null);
  const problem = p?.levels.find((l) => l.problem)?.problem;
  return (
    <Block>
      <Muted>Enter a budget to see the most reliable design that fits, the traffic it handles, and possible savings if nothing fits.</Muted>
      <form className="mt-3 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <label className="flex-1 text-xs font-medium text-slate-600">Budget a month ($)<NumInput label="Budget a month" value={budget} min={1} allowEmpty onChange={setBudget} className="mt-1 w-full" /></label>
        <Button variant="primary" type="submit" disabled={!budget || busy}>Find the best design</Button>
      </form>
      <div className="mt-2.5"><Toggle label="It may change component types" checked={swaps} onChange={setSwaps} hint="For example another kind of database. The application has to change with it." /></div>
      {own && <div className="mt-1.5"><Toggle label="Use real AWS charges" checked={everything} onChange={setEverything} hint="Also logs, data sent out, traffic between zones and standby replicas. Off: only the price chart." /></div>}
      {busy && <div className="mt-3"><Spinner label="Trying designs" /></div>}
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
      {plan && plan.arch !== arch && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">The design changed since this ran. Run it again for current numbers.</p>}
      {p && (
        <div className="mt-4">
          <p className="text-[13px] leading-relaxed text-slate-800">
            {best ? <><b>{money(p.budget)}</b> a month buys the <b>{best.name}</b> design. </> : problem ? <>No design carries this load, whatever the budget. </> : <><b>{money(p.budget)}</b> a month is not enough for this load. </>}
            {p.capacity && (best
              ? <>It could grow to <b className="tabular-nums">{p.capacity.rps.toLocaleString()} requests a second</b>, {p.capacity.times}× today's, before {p.capacity.limitedBy === "budget" ? "the budget runs out" : "a component reaches its largest size"}.</>
              : <>It carries <b className="tabular-nums">{p.capacity.rps.toLocaleString()} requests a second</b>, {Math.round(p.capacity.times * 100)}% of today's.</>)}
            {!best && !p.capacity && p.floorCost !== null && p.floorCost > p.budget && <>Even with almost no traffic, the components that always run cost <b>{money(p.floorCost)}</b>.</>}
          </p>
          {problem && !best && <Muted className="mt-1">{problem}</Muted>}
          <ul className="mt-3 space-y-2" aria-label="Designs">{p.levels.filter((l) => l.cost !== null).map((l) => <LevelCard key={l.id} l={l} best={l.id === p.recommended} onUse={() => use(l)} />)}</ul>
          {p.giveUps.length > 0 && next && (
            <div className="mt-4">
              <h3 className="text-[13px] font-semibold text-slate-900">Ways to reduce the {next.name} design's {money(next.cost)}</h3>
              <Muted>Each on its own. Together they save less than their sum.</Muted>
              <ul className="mt-1.5 divide-y divide-slate-200/70 text-xs">
                {p.giveUps.map((g) => <li key={g.id} className="flex items-start gap-3 py-2"><span className="flex-1 leading-relaxed text-slate-700">{g.text}</span><span className="shrink-0 text-right tabular-nums"><b className="font-semibold text-emerald-700">−{money(g.saving)}</b><span className="block text-slate-600">{money(g.cost)}{g.fits ? ", fits" : ""}</span></span></li>)}
              </ul>
            </div>
          )}
          {p.notes.map((n) => <Muted key={n} className="mt-2">{n}</Muted>)}
        </div>
      )}
    </Block>
  );
}
