// Summary of the current run: does it work and why, what to do next, then where the money and the time go,
// and every table behind a "Show …" toggle. Every number is an engine figure and opens its derivation on click.
import { useMemo, useState, type ReactNode } from "react";
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { AT_RISK_UTILISATION, compare, costBreakdown, edgeId } from "@systemcraft/engine";
import { getType } from "@systemcraft/knowledge";
import { getState, go, resilienceOf, reveal, safeRun, setState, toast, trySurge, updateArch, useStore } from "../store";
import { Num } from "../components/Num";
import { Button } from "../components/ui";
import { Block, Delta, Disclosure, Dot, Meter, Muted, Segmented } from "../components/kit";
import { Icon, RoleIcon } from "../components/Icon";
import { besideCache, humanTiers, gapOf, plainEdges, failsText, fmtPv, fullest, healthStyle, markedPath, money, plainNames, signed, unfinished, billedLess, strayEntries } from "../format";
import { Help } from "../help";
import { DiagnosticsTray } from "./Totals";
import { ConfidenceCard, CostLeavesOut, EstimateNote } from "../components/Confidence";
import { CheapestFixCard } from "../components/FixCard";
import { numberFormat } from "../format";
import { tierLabel } from "../format";

export function ResultsPanel() {
  const result = useStore((s) => s.result);
  const std = useStore((s) => s.standardResult);
  const arch = useStore((s) => s.arch);
  const overlay = useStore((s) => s.overlay);
  const [which, setWhich] = useState<"own" | "standard">("own");
  if (overlay) {
    return (
      <div>
        {/* the stress test at the design's own peak is the design */}
        {overlay.result.runHash !== result.runHash && <p className="mx-4 mt-4 rounded-lg bg-violet-50 px-3 py-2 text-xs text-violet-900">Figures for <b className="font-semibold">{overlay.label}</b>, not your design as it is.</p>}
        <ResultView result={overlay.result} arch={overlay.arch ?? arch} />
      </div>
    );
  }
  const after = result.verdict === "INVALID" ? null : <><SinceSaved r={result} /><CheapestFixCard arch={arch} result={result} /><NextStep r={result} peak={arch.workload.peakMultiplier ?? 1} /><div className="mt-2"><ConfidenceCard arch={arch} /></div></>;
  if (!std) return <ResultView result={result} arch={arch} after={after} />;
  return (
    <div>
      <div className="flex items-center justify-between px-4 pt-3">
        <span className="text-xs text-slate-600">Figures</span>
        <Segmented size="xs" value={which} onChange={setWhich} options={[{ value: "own", label: "With extra assumptions" }, { value: "standard", label: "Price chart only" }]} />
      </div>
      <ResultView result={which === "own" ? result : std} arch={which === "own" ? arch : { ...arch, profile: "standard" }} after={after} />
    </div>
  );
}

type Check = EngineResult["checks"][number];
const PASS: Record<string, string> = { capacity: "Handles the traffic", drain: "Queues clear in time", budget: "Within budget", latency: "Within the latency limit", limits: "Within AWS limits" };
const FAIL: Record<string, string> = { capacity: "Cannot handle the traffic", drain: "Queues do not clear in time", budget: "Over budget", latency: "Over the latency limit", limits: "Over an AWS limit" };

/** One check in words, with the figure that decided it. */
function CheckRow({ c, r, arch }: { c: Check; r: EngineResult; arch: Architecture }) {
  const plain = (t: string) => plainNames(humanTiers(t), r.nodes);
  const says = (t: string, v: number | null) => v !== null && t.replace(/,/g, "").includes(String(v));
  const top = fullest(r);
  // parts equally full, at least to the shown percent, share the line: the canvas marks them alike
  const level = top ? [top, ...r.nodes.filter((n) => n !== top && n.health === top.health && n.utilisation?.value != null && Math.abs(n.utilisation.value - top.utilisation!.value!) < 0.05)] : [];
  // every overloaded part counts, a queue's worker included, so that this line and the canvas name the same worst one
  const worst = top?.health === "critical" ? top : r.nodes.find((n) => n.nodeId === c.limiting?.nodeId && n.utilisation?.value != null);
  const full = r.nodes.filter((n) => n.health === "critical").length;
  const behind = r.nodes.filter((n) => n.health === "saturated_draining");
  const { budgetMonthlyUSD: budget, maxLatencyMs: limit, latencyStat: stat } = arch.constraints;
  // at a higher peak than the design's own, the total in the top bar is the one with every copy on all month: so is this
  const today = useStore((s) => s.result), kept = billedLess(today, r) && (r.costAlways.value ?? Infinity) <= (budget ?? 0);
  const time = stat === "p95" || stat === "p99" ? r.latency[stat] : r.latency.mean;
  return (
    <li className="flex gap-2.5">
      <span aria-hidden className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${c.passed ? "bg-emerald-600" : "bg-rose-600"}`}>{c.passed ? "✓" : "✕"}</span>
      <span className="min-w-0 text-[13px] leading-snug">
        <span className={`font-semibold ${c.passed ? "text-slate-900" : "text-rose-800"}`}>{(c.passed ? PASS : FAIL)[c.id] ?? c.id}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">
          {!c.passed && c.id === "capacity" && worst ? <span title={c.message}>{full > 1 ? `${full} components are over capacity. The worst is ` : ""}<button className="font-medium text-indigo-700 hover:underline" onClick={() => reveal(worst.nodeId)}>{worst.label}</button>{full > 1 ? "" : " is over capacity"}, at <Num pv={worst.utilisation} format="short" /> of its capacity.</span>
            : !c.passed ? <>{plain(c.message)}{c.limiting && r.figures[c.limiting.figure] && r.figures[c.limiting.figure].value !== null && !says(c.message, r.figures[c.limiting.figure].value) && <> <span className="whitespace-nowrap">(<Num pv={r.figures[c.limiting.figure]} />)</span></>}</>
            : c.id === "capacity" && top ? <>{level.length > 1 ? "Busiest components: " : "Busiest component: "}{level.map((n, i) => <span key={n.nodeId}>{i > 0 && (i === level.length - 1 ? " and " : ", ")}<button className="font-medium text-indigo-700 hover:underline" onClick={() => reveal(n.nodeId)}>{n.label}</button></span>)}, {level.length > 1 ? (level.length > 2 ? "all at" : "both at") : "at"} <Num pv={top.utilisation} format="short" />{behind.length > 0 && <span className="mt-0.5 block">{behind.map((n) => n.label).join(" and ")} {behind.length > 1 ? "get" : "gets"} more than {behind.length > 1 ? "they" : "it"} can do at the peak, and {behind.length > 1 ? "catch" : "catches"} up from a queue afterwards.</span>}</>
            : c.id === "budget" && budget !== null ? <><Num pv={kept ? r.costAlways : r.monthlyCost} /> of {money(budget, true)}{kept && ", with every replica on all month"}</>
            : c.id === "latency" && limit !== null ? <><Num pv={time} /> of {limit} ms{stat && stat !== "mean" ? `, for ${stat === "p95" ? "95" : "99"} of 100 requests` : ""}</>
            : c.message}
        </span>
      </span>
    </li>
  );
}

/** Whether the design still works with one copy of any part lost, when that is asked of it, and the parts it depends on. */
function SurvivalRow({ r }: { r: EngineResult }) {
  const ok = r.reliability.resilient === true, ids = r.reliability.fragileNodeIds ?? [], single = ids.filter((id) => r.reliability.spofNodeIds.includes(id)), short = ids.filter((id) => !single.includes(id));
  const links = (list: string[]) => list.slice(0, 4).map((id, i) => <span key={id}>{i > 0 && (i === Math.min(list.length, 4) - 1 && list.length <= 4 ? " and " : ", ")}<button className="font-medium text-indigo-700 hover:underline" onClick={() => reveal(id)}>{r.nodes.find((n) => n.nodeId === id)?.label ?? id}</button></span>);
  const more = (list: string[]) => (list.length > 4 ? ` and ${list.length - 4} more` : "");
  return (
    <li className="flex gap-2.5" data-testid="survival">
      <span aria-hidden className={`mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white ${ok ? "bg-emerald-600" : "bg-rose-600"}`}>{ok ? "✓" : "✕"}</span>
      <span className="min-w-0 text-[13px] leading-snug">
        <span className={`font-semibold ${ok ? "text-slate-900" : "text-rose-800"}`}>{ok ? "Survives losing one replica" : "Does not survive losing one replica"}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">
          {ok ? "If any one replica is lost, the rest still handles the load." : <>
            {single.length > 0 && <>{links(single)}{more(single)} {single.length > 1 ? "have" : "has"} only one replica. </>}
            {short.length > 0 && <>Without one replica of {links(short)}{more(short)}, the rest is over capacity or too slow.</>}
          </>}
        </span>
      </span>
    </li>
  );
}

/** After "Save this version": what the edits since then have changed. */
function SinceSaved({ r }: { r: EngineResult }) {
  // the last saved of the versions that are being compared
  const saved = useStore((s) => s.snapshots.filter((x) => s.compareRefs.includes(x.id)).at(-1));
  const before = useMemo(() => (saved ? safeRun(saved.arch, { skipReliability: true }) : null), [saved]);
  if (!saved || !before || before.runHash === r.runHash) return null;
  const c = compare(before, r), ms = c.latency.delta;
  return (
    <p data-testid="since-saved" className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-700">
      Since <b className="font-semibold">{saved.name}</b>: {c.verdictChanged && <><b className={`font-semibold ${c.b.verdict === "FEASIBLE" ? "text-emerald-700" : "text-rose-700"}`}>{c.b.verdict === "FEASIBLE" ? "it passes now" : c.b.verdict === "INFEASIBLE" ? "it no longer passes" : "it has errors now"}</b>, </>}cost <Delta value={c.cost.delta.value} text={signed(c.cost.delta.value, "usd_per_month")} />{(ms.state ?? "OK") === "OK" && <>, latency <Delta value={ms.value} text={signed(ms.value, "ms")} /></>}. <button className="font-medium text-indigo-700 hover:underline" onClick={() => go("compare")}>See every difference</button>
    </p>
  );
}

const isEdge = (e: Architecture["edges"][number], id: string) => id === e.id || id === edgeId(e) || id === `${e.from}~${e.to}` || id === `${e.from}->${e.to}`;

/** Opens the traffic, budget and response-time settings in the top bar. */
const TrafficLink = () => <button className="font-medium text-indigo-700 hover:underline" onClick={() => document.querySelector<HTMLButtonElement>("[data-tour=workload] button")?.click()}>Traffic</button>;

/** What stops the design being worked out, each with its fix. */
function Errors({ r }: { r: EngineResult }) {
  const nodes = useStore((s) => s.arch.nodes);
  const errors = r.issues.filter((i) => i.severity === "error");
  // one mistake repeated on many connections is one thing to fix
  const same = new Map<string, typeof errors>();
  for (const i of errors) { const at = i.edgeId ? i.message.replace(/^.*?: /, "") : `${i.message}${i.nodeId ?? ""}`; same.set(at, [...(same.get(at) ?? []), i]); }
  const drop = (ids: string[]) => { updateArch((a) => { a.edges = a.edges.filter((e) => !ids.some((id) => isEdge(e, id))); }); toast(`Removed ${ids.length === 1 ? "the connection" : `${ids.length} connections`}. Ctrl+Z undoes it.`); };
  return (
    <ul className="mt-3 space-y-2" aria-label="Errors">
      {[...same].filter(([, list]) => list.length > 1).map(([what, list]) => {
        const ids = list.map((i) => i.edgeId!), traffic = /traffic must be/.test(what);
        return (
          <li key={what} className="rounded-lg bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-900">
            <b className="font-semibold">{list.length} connections have the same mistake:</b> {what}
            <span className="mt-0.5 block text-slate-700">{list.slice(0, 3).map((i) => plainEdges(`edge ${i.edgeId}`, nodes).replace("The connection from ", "")).join(", ")}{list.length > 3 && ` and ${list.length - 3} more`}.</span>
            <span className="mt-1 flex flex-wrap gap-x-3">
              {traffic && <button className="font-medium text-indigo-700 hover:underline" onClick={() => { updateArch((a) => { for (const e of a.edges) if (ids.some((id) => isEdge(e, id))) e.traffic = "both"; }); toast(`Set ${ids.length} connections to carry reads and writes. Ctrl+Z undoes it.`); }}>Let them all carry reads and writes</button>}
              <button className="font-medium text-indigo-700 hover:underline" onClick={() => drop(ids)}>Remove all {ids.length}</button>
            </span>
          </li>
        );
      })}
      {[...same.values()].filter((l) => l.length === 1).flat().map((i, k) => (
        <li key={k} className="rounded-lg bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-900">
          {plainEdges(plainNames(i.message, r.nodes), nodes)}{i.fix && <span className="mt-0.5 block text-slate-700">Fix: {i.fix}</span>}
          {i.nodeId && <button className="mt-1 block font-medium text-indigo-700 hover:underline" onClick={() => reveal(i.nodeId!)}>Show on canvas</button>}
          {i.edgeId && getState().arch.edges.some((e) => isEdge(e, i.edgeId!)) && <button className="mt-1 block font-medium text-indigo-700 hover:underline" onClick={() => drop([i.edgeId!])}>Remove this connection</button>}
        </li>
      ))}
    </ul>
  );
}

/** The one thing worth trying next on a design that works. A failing design gets its suggested fix instead. */
function NextStep({ r, peak }: { r: EngineResult; peak: number }) {
  const top = fullest(r);
  const cheapest = useStore((s) => s.cheapestFound) === r.runHash;
  /** the first level the surge tool offers that is more than the design's own peak */
  const next = [3, 5, 10].find((k) => k > peak);
  if (r.verdict !== "FEASIBLE" || !top || gapOf(r)) return null; // a design with a part missing is to be finished first
  const tight = top.utilisation!.value! >= AT_RISK_UTILISATION;
  return (
    <div data-testid="next-step" className="mt-4 rounded-xl bg-indigo-50 px-3.5 py-3">
      <p className="text-[13px] leading-relaxed text-indigo-950">
        {tight ? <><b className="font-semibold">{top.label} has little room left.</b> {next ? "See which component reaches its limit first as traffic grows, and what more capacity costs." : "It already carries a peak of ten times its normal traffic or more."}{cheapest && " It is the cheapest design found, so what it saves is spare capacity."}</>
          : top.health === "warning" ? <><b className="font-semibold">It passes, and {top.label} is near capacity.</b> {next ? "See what more traffic would need." : ""}</>
          : <><b className="font-semibold">There is spare capacity.</b> {next ? cheapest ? "Test more traffic." : "Test more traffic, or look for a lower-cost design." : cheapest ? "This is the lowest-cost design found." : "Look for a lower-cost design."}</>}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {next && <Button size="xs" variant="primary" onClick={() => trySurge(next)}>Try {next}× traffic</Button>}
        {cheapest ? tight && <Button size="xs" variant={next ? undefined : "primary"} onClick={() => reveal(top.nodeId)}>Give {top.label} more room</Button>
          : <Button size="xs" variant={next ? undefined : "primary"} onClick={() => setState({ tab: "ai", aiTab: "architect", architectAsk: true })}>Reduce the cost</Button>}
      </div>
    </div>
  );
}

export function ResultView({ result: r, arch, after }: { result: EngineResult; arch: Architecture; after?: ReactNode }) {
  const s = { nonce: useStore((x) => x.lookNonce) };
  const checked = r.checks.filter((c) => c.state !== "NOT_APPLICABLE").sort((a, b) => Number(a.passed) - Number(b.passed));
  const unset = [arch.constraints.budgetMonthlyUSD === null && "a budget", arch.constraints.maxLatencyMs === null && "a latency limit"].filter(Boolean);
  const loose = new Set(r.issues.filter((i) => i.code === "DISCONNECTED_NODE").map((i) => i.nodeId)), idle = r.nodes.filter((n) => loose.has(n.nodeId));
  const errors = r.issues.filter((i) => i.severity === "error").length;
  const warnings = r.issues.filter((i) => i.severity === "warning").length;
  if (arch.nodes.length === 0) return <Block><p className="text-[13px] leading-relaxed text-slate-600"><b className="font-semibold text-slate-900">No components yet.</b> Add a component to see whether the design passes, what it costs and how fast it responds.</p></Block>;
  if (unfinished(r, arch)) return (
    <div className="pb-4">
      <Block>
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">Not connected yet</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-600">No request reaches a component so far. Drag from the dot on the right edge of one component to the next, in the order a request visits them.</p>
      </Block>
      <div className="border-t border-slate-200" />
      <Block><CostShare r={r} arch={arch} open /></Block>
    </div>
  );
  if (arch.workload.rps === 0 && r.verdict !== "INVALID") return (
    <div className="pb-4">
      <Block>
        <h2 className="text-lg font-semibold tracking-tight text-slate-900">No traffic set</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-600">Without requests, any design passes. Enter how many requests a second to expect under <TrafficLink />.</p>
      </Block>
      <div className="border-t border-slate-200" />
      <Block><CostShare r={r} arch={arch} open /></Block>
    </div>
  );
  const gap = gapOf(r), storeless = gap?.issue, lost = !!arch.constraints.requireN1 && r.verdict !== "INVALID" && r.reliability.resilient === false && !!r.reliability.fragileNodeIds?.length;
  return (
    <div className="pb-4">
      <Block>
        <h2 key={s.nonce} className={`${s.nonce ? "sc-look" : ""} text-lg font-semibold tracking-tight ${storeless ? "text-amber-800" : r.verdict === "FEASIBLE" ? "text-emerald-700" : r.verdict === "INFEASIBLE" ? "text-rose-700" : "text-slate-900"}`} title={r.verdict}>
          {gap ? gap.title : r.verdict === "FEASIBLE" ? arch.nodes.length === 1 ? "This component is within its limits" : "This design passes" : r.verdict === "INFEASIBLE" ? "This design does not pass" : "This design has errors"}
        </h2>
        {r.verdict === "INVALID" ? <p className="mt-1 text-[13px] leading-relaxed text-slate-700">Nothing can be calculated until {errors > 1 ? "these are" : "this is"} fixed:</p>
          : r.verdict === "INFEASIBLE" && !lost && checked.every((c) => c.passed) ? <p className="mt-1 text-[13px] leading-relaxed text-slate-700">{failsText(r)}</p> : null}
        {storeless && <p data-testid={storeless.code === "CACHE_WITHOUT_STORE" ? "no-store" : "gap"} className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">{plainNames(storeless.message, r.nodes)} {storeless.fix} The checks below only cover the components that are drawn. <button className="font-medium text-indigo-700 hover:underline" onClick={() => reveal(storeless.nodeId!)}>Show on canvas</button></p>}
        {r.verdict === "INVALID" && <Errors r={r} />}
        {(checked.length > 0 || lost) && <ul className="mt-3 space-y-3" aria-label="Checks">{checked.filter((c) => !c.passed).map((c) => <CheckRow key={c.id} c={c} r={r} arch={arch} />)}{lost && <SurvivalRow r={r} />}{checked.filter((c) => c.passed).map((c) => <CheckRow key={c.id} c={c} r={r} arch={arch} />)}{arch.constraints.requireN1 && r.reliability.resilient === true && <SurvivalRow r={r} />}</ul>}
        {r.verdict !== "INVALID" && <Muted className="mt-3">
          {unset.length < 2 && <>The {unset.length === 0 ? "budget and the latency limit are" : arch.constraints.budgetMonthlyUSD !== null ? "budget is" : "latency limit is"} set under <TrafficLink />. </>}
          {unset.length === 1 ? <>Add {unset[0]} there to check that too.</> : unset.length ? <>Add {unset.join(" or ")} under <TrafficLink /> to check that too.</> : null}
        </Muted>}
        {r.issues.filter((i) => i.code === "CACHE_TAKES_NOTHING" && i.nodeId).map((i) => (
          <div key={i.nodeId} data-testid="cache-beside" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
            {plainNames(i.message, r.nodes)}
            <div className="mt-1.5 flex flex-wrap gap-1.5">{besideCache(arch, i.nodeId!).slice(0, 3).map((x) => (
              <button key={x.id} className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-amber-100" onClick={() => updateArch((a) => { a.nodes.find((n) => n.id === i.nodeId)!.config.fronts = x.id; })}>Answer reads for {x.label ?? x.id}</button>
            ))}</div>
          </div>
        ))}
        {r.verdict !== "INVALID" && strayEntries(arch).map((n) => (
          <p key={n.id} data-testid="stray-entry" className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900"><b className="font-semibold">Nothing leads to <button className="font-medium text-indigo-700 hover:underline" onClick={() => reveal(n.id)}>{n.label || n.id}</button></b>, so requests are taken to start there as well as at the front of the design. Draw a connection to it, or remove it.</p>
        ))}
        {idle.length > (gap?.issue.nodeId === idle[0]?.nodeId ? 1 : 0) && r.verdict !== "INVALID" && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900"><b className="font-semibold">{idle.length === 1 ? "One component is" : `${idle.length} components are`} not connected</b>, so no request reaches {idle.length === 1 ? "it" : "them"}: {idle.slice(0, 4).map((x, k) => <span key={x.nodeId}>{k > 0 && ", "}<button className="font-medium text-indigo-700 hover:underline" onClick={() => reveal(x.nodeId)}>{x.label}</button></span>)}{idle.length > 4 && ` and ${idle.length - 4} more`}. The cost still counts {idle.length === 1 ? "it" : "them"}.</p>}
        {r.verdict !== "INVALID" && <EstimateNote arch={arch} />}
        {after}
      </Block>

      <div className="border-t border-slate-200" />
      {/* one line each with its answer; the workings open below it */}
      <Block>
        <CostShare r={r} arch={arch} />
        <SlowPath r={r} />
        <Disclosure label="Details" defaultOpen={errors > 0}>
        {r.verdict !== "INVALID" && <>
        <button data-tour="prove" type="button" className="mb-1.5 flex w-full items-center gap-2.5 rounded-lg border border-slate-200 px-3 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50" onClick={() => setState({ prove: true })}>
          <span className="text-emerald-700"><Icon name="proof" size={16} /></span>
          <span className="min-w-0 text-[13px] font-semibold text-slate-900">Calculation details<span className="block text-xs font-normal text-slate-600">See the calculation of every figure</span></span>
        </button>
        <Disclosure label="Every component" count={r.nodes.length}><ComponentList r={r} /></Disclosure>
        {r.limits && r.limits.length > 0 && <Disclosure label="AWS limits" count={r.limits.length}><AwsLimits r={r} /></Disclosure>}
        <Disclosure label="Cost details"><CostDetails r={r} arch={arch} /></Disclosure>
        <Disclosure label="Price rows used" count={r.costLines.length}><PriceRows r={r} /></Disclosure>
        <Disclosure label="Reliability"><Reliability r={r} /></Disclosure>
        </>}
        <Disclosure label={errors ? `Diagnostics (${errors} error${errors > 1 ? "s" : ""})` : warnings ? `Diagnostics (${warnings} warning${warnings > 1 ? "s" : ""})` : "Diagnostics"} count={errors || warnings ? undefined : r.issues.length} defaultOpen={errors > 0}>
          <div className="-ml-3"><DiagnosticsTray issues={r.issues.map((i) => ({ ...i, message: plainEdges(plainNames(i.message, r.nodes), arch.nodes) }))} /></div>
          {r.verdict !== "INVALID" && (!r.selfChecks.loadBalance || !r.selfChecks.costsSum || r.selfChecks.notes.length > 0) && (
            <Muted className="mt-2">Self-checks: load balance {r.selfChecks.loadBalance ? "ok" : "FAILED"}, costs sum {r.selfChecks.costsSum ? "ok" : "FAILED"}{r.selfChecks.notes.length > 0 && <> ({r.selfChecks.notes.join("; ")})</>}</Muted>
          )}
        </Disclosure>
        </Disclosure>
      </Block>
      <p className="px-4 text-[11px] leading-relaxed text-slate-600" title={`${r.profile} profile, ${r.priceBookVersion}, ${r.engineVersion}, run ${r.runId}`}>All figures are calculated by the engine, not by AI.</p>
    </div>
  );
}

/** A line of the Summary: what it is about on the left, its short answer on the right. */
const Answer = ({ asks, says }: { asks: string; says?: string }) => <span className="flex items-baseline justify-between gap-3"><span className="shrink-0">{asks}</span>{says && <span className="min-w-0 truncate text-xs font-normal text-slate-600">{says}</span>}</span>;

/** Cost by component: one stacked bar and the top items. */
function CostShare({ r, arch, open = false }: { r: EngineResult; arch: Architecture; open?: boolean }) {
  // shares and remainders come from the engine (costBreakdown); this component only draws them
  const b = costBreakdown(r, { top: 4 });
  const total = b.total;
  const items = b.rows.map((x) => ({ id: x.nodeId, label: x.label, pv: r.nodes.find((n) => n.nodeId === x.nodeId)!.monthlyCost, v: x.cost, share: x.sharePct }));
  const other = b.other.cost;
  const COLORS = ["bg-indigo-500", "bg-sky-400", "bg-violet-400", "bg-teal-400"]; // the top items; everything after them is the grey "more components"
  const top = items.slice(0, COLORS.length);
  const rest = b.rest;
  if (total <= 0) return null;
  return (
    <Disclosure defaultOpen={open} label={<Answer asks="Cost by component" says={top[0] && `${top[0].label}, ${numberFormat(0).format(top[0].share)}%`} />}>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
        {items.map((x, i) => <div key={x.id} className={`${i < top.length ? COLORS[i] : "bg-slate-300"} border-r border-slate-200 last:border-r-0`} style={{ width: `${x.share}%` }} title={`${x.label}: ${money(x.v)}`} />)}
        {other > 0.005 && <div className="bg-slate-300" style={{ width: `${b.other.sharePct}%` }} title={`Other costs: ${money(other)}`} />}
      </div>
      <ul className="mt-3 space-y-1.5">
        {top.map((x, i) => (
          <li key={x.id} className="flex items-center gap-2 text-[13px]">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-sm ${COLORS[i]}`} />
            <button className="min-w-0 flex-1 truncate text-left text-slate-700 hover:text-slate-900" onClick={() => reveal(x.id)}>{x.label}</button>
            <span className="text-xs text-slate-600">{numberFormat(0).format(x.share)}%</span>
            <span className="min-w-20 shrink-0 whitespace-nowrap text-right tabular-nums text-slate-900"><Num pv={x.pv} /></span>
          </li>
        ))}
        {(rest.parts > 0 || other > 0.005) && (
          <li className="flex items-center gap-2 text-[13px] text-slate-600">
            <span className="h-2.5 w-2.5 shrink-0 rounded-sm bg-slate-300" />
            <span className="flex-1">{rest.parts > 0 ? `${rest.parts} more component${rest.parts > 1 ? "s" : ""}` : ""}{rest.parts > 0 && other > 0.005 ? " and " : ""}{other > 0.005 ? "other costs" : ""}</span>
            <span className="min-w-20 shrink-0 whitespace-nowrap text-right tabular-nums">{money(rest.cost, true)}</span>
          </li>
        )}
      </ul>
      <CostLeavesOut arch={arch} />
    </Disclosure>
  );
}

/** The slowest route a request can take: one row a part, in order, with its share of the time. */
function SlowPath({ r }: { r: EngineResult }) {
  const marked = markedPath(r);
  const path = marked.ids.map((id) => r.nodes.find((n) => n.nodeId === id)).filter((n): n is NonNullable<typeof n> => !!n);
  if (!path.length) return null;
  const most = Math.max(...path.map((n) => n.latency.value ?? 0)) || 1;
  const slowest = path.reduce((a, b) => ((b.latency.value ?? 0) > (a.latency.value ?? 0) ? b : a));
  return (
    <Disclosure label={<Answer asks={marked.overloaded ? "The overloaded route" : "Latency by component"} says={marked.overloaded ? path.filter((n) => n.health === "critical").map((n) => n.label).join(", ") : `${slowest.label}, ${fmtPv(slowest.latency, "short")}`} />}>
      <Muted className="mb-2">{marked.overloaded ? "The marked components are over capacity, so a backlog builds up there." : "The slowest route a request can take, in order."}</Muted>
      <ol className="space-y-1.5">
        {path.map((n) => (
          <li key={n.nodeId} className="flex items-center gap-2 text-[13px]">
            <button className="w-[42%] truncate text-left text-slate-700 hover:text-slate-900" onClick={() => reveal(n.nodeId)}>{n.label}</button>
            <span className="h-1.5 flex-1" aria-hidden>{n.latency.value !== null && <span className="block h-full rounded-full bg-violet-500" style={{ width: `${Math.max(2, (100 * n.latency.value) / most)}%` }} />}</span>
            <span className="min-w-20 shrink-0 whitespace-nowrap text-right tabular-nums text-slate-900"><Num pv={n.latency} /></span>
          </li>
        ))}
      </ol>
      {!marked.overloaded && <Muted className="mt-2">Together <b className="font-semibold text-slate-900"><Num pv={r.latency.mean} /></b>. {r.latency.expected.value !== null && r.latency.mean.value !== null && Math.abs(r.latency.expected.value - r.latency.mean.value) > 0.005 ? <>The average request often takes a shorter route and needs <Num pv={r.latency.expected} />.</> : "Every request takes this route."}</Muted>}
    </Disclosure>
  );
}

function ComponentList({ r }: { r: EngineResult }) {
  return (
    <ul className="space-y-2.5">
      {r.nodes.map((n) => {
        const hs = healthStyle(n.health);
        return (
          <li key={n.nodeId}>
            <div className="relative flex w-full items-center gap-2.5 rounded-lg text-left hover:bg-slate-100">
              <RoleIcon role={getType(n.type)?.role ?? "compute"} size={26} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2 text-[13px]">
                  {/* the name's button covers the whole row; the figures lie above it, each with its own */}
                  <button type="button" className="min-h-6 truncate font-medium text-slate-800 after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-indigo-600" onClick={() => reveal(n.nodeId)}>{n.label}</button>
                  <span className="relative z-10 shrink-0 tabular-nums text-slate-700"><Num pv={n.monthlyCost} /></span>
                </span>
                <span className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-slate-600">
                  <span className="truncate">{tierLabel(n.tierId)} × {n.replicas} · <span className={hs.text}>{hs.label}</span></span>
                  <span className="relative z-10 shrink-0">{n.utilisation ? <Num pv={n.utilisation} /> : "no limit"}</span>
                </span>
                {n.utilisation && <Meter value={(n.utilisation.value ?? 0) / 100} className="mt-1" />}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Production profile: how much of each AWS limit the design uses at peak, fullest first. */
function AwsLimits({ r }: { r: EngineResult }) {
  const name = (id: string) => r.nodes.find((n) => n.nodeId === id)?.label ?? id;
  return (
    <ul className="divide-y divide-slate-100 text-xs">
      {r.limits!.map((l) => (
        <li key={l.id} className="py-2">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 text-slate-800">{l.label} <span className="text-slate-600">· {l.nodeIds.map(name).join(", ")}</span></span>
            <span className={`shrink-0 tabular-nums ${l.passed ? "text-slate-600" : "font-semibold text-rose-700"}`}><Num pv={l.used} /> of <Num pv={r.figures[`limit.${l.id}.max`]} /></span>
          </div>
          <Meter value={l.usedPct / 100} className="mt-1.5" />
          {l.quota && !l.passed && <p className="mt-1 text-slate-600">AWS raises this on request. Once it has, enter the new value under Workload → Model.</p>}
        </li>
      ))}
    </ul>
  );
}

function CostDetails({ r, arch }: { r: EngineResult; arch: Architecture }) {
  const prov = arch.workload.peakProvisioning ?? "during_peak";
  return (
    <div className="space-y-2 text-xs text-slate-600">
      <div className="grid grid-cols-2 gap-2">
        <div className={`rounded-lg border p-2.5 ${prov === "during_peak" ? "border-indigo-300 bg-indigo-50/50" : "border-slate-200"}`}>
          <div className="text-[11px] text-slate-600">Peak capacity billed only during peaks{prov === "during_peak" ? " (in use)" : ""}</div>
          <div className="mt-0.5 text-sm font-semibold text-slate-900"><Num pv={r.costDuringPeak} /></div>
        </div>
        <div className={`rounded-lg border p-2.5 ${prov === "always" ? "border-indigo-300 bg-indigo-50/50" : "border-slate-200"}`}>
          <div className="text-[11px] text-slate-600">Peak capacity billed all month{prov === "always" ? " (in use)" : ""}</div>
          <div className="mt-0.5 text-sm font-semibold text-slate-900"><Num pv={r.costAlways} /></div>
        </div>
      </div>
      {r.figures["check.budget.headroom"] && r.figures["check.budget.headroom"].state === "OK" && <div>Budget left: <Num pv={r.figures["check.budget.headroom"]} /></div>}
      {r.transfer && <div>Data sent out: <Num pv={r.transfer.gb} />, costing <Num pv={r.transfer.cost} /></div>}
      {r.crossZone && <div>Between zones: <Num pv={r.crossZone.gb} />, costing <Num pv={r.crossZone.cost} /></div>}
      {r.costRange && <div>Likely range: <Num pv={r.costRange.low} /> to <Num pv={r.costRange.high} /></div>}
    </div>
  );
}

function PriceRows({ r }: { r: EngineResult }) {
  return (
    <ul className="divide-y divide-slate-100 text-xs">
      {r.costLines.map((l) => (
        <li key={l.id} className="flex items-start justify-between gap-3 py-1.5">
          <span className="min-w-0">
            <span className="block truncate text-slate-800">{l.description}</span>
            <span className="block text-[11px] text-slate-600">{numberFormat(3).format(l.quantity)} {l.quantity === 1 ? l.unit.replace(/^(instance-month|hour|month|GB-month)s$/, "$1") : l.unit} × ${l.unitPrice} · {l.priceId}</span>
          </span>
          <span className="shrink-0 tabular-nums"><Num pv={l.cost} /></span>
        </li>
      ))}
      <li className="flex justify-between py-1.5 font-semibold text-slate-900"><span>Total</span><Num pv={r.monthlyCost} /></li>
    </ul>
  );
}

function Reliability({ r }: { r: EngineResult }) {
  const label = (id: string) => r.nodes.find((n) => n.nodeId === id)?.label ?? id;
  // the fast run on screen skips the lose-one-replica test; its verdict arrives from the worker moments later
  const pending = useStore((s) => s.fullPending && s.result === r);
  const res = useStore((s) => resilienceOf(s, r));
  const resilient = res?.resilient ?? null;
  const notes = res?.resilienceNotes ?? r.reliability.resilienceNotes;
  const rel = r.reliability;
  return (
    <div className="space-y-1.5 text-xs text-slate-600">
      <div className="flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-1">Availability<Help topic="availability" /> <b className="text-slate-900"><Num pv={rel.availability} format="avail" /></b></span>
        {resilient === true ? <Dot tone="green">Survives losing one replica</Dot> : resilient === false ? <Dot tone="red">Does not survive losing one replica</Dot> : pending ? <Dot tone="slate">Checking…</Dot> : <Dot tone="slate">Not assessed</Dot>}
      </div>
      {rel.spofNodeIds.length > 0 && <div className="text-amber-800">Single points of failure<Help topic="spof" />: {rel.spofNodeIds.map(label).join(", ")}</div>}
      {notes.length > 0 && <ul className="list-disc space-y-0.5 pl-4">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
    </div>
  );
}
