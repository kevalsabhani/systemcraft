// The Architect: the cheapest feasible design that respects every confirmed constraint.
// Server: POST /api/ai/architect (LLM or deterministic proposer). Offline: designsTried, runArchitect in the browser (label "baseline").
import { useEffect, useMemo, useRef, useState } from "react";
import type { AiNotice, ArchitectResult, Architecture, GroundingReport, DecisionCode, LedgerStep, Mutation, ConstraintKind, ConstraintSuggestion, QualConstraint, AiLabel } from "@systemcraft/shared";
import { describeSteps, designsTried, parseMutationId, readRules, statedLimits, rulesText, compare } from "@systemcraft/engine";
import { api, errorText, isOffline } from "../../api";
import { inBackground, stopBackground } from "../../background";
import { applyDesign, sendToCompare, setState, toast, useStore } from "../../store";
import { Badge, Button, ErrorNote, InfoNote, Select, Spinner, Toggle, VerdictBadge } from "../../components/ui";
import { Disclosure } from "../../components/kit";
import { Num } from "../../components/Num";
import { humanTiers, money, tierLabel, signed, utilizationLimit } from "../../format";
import { Help } from "../../help";
import { LabelBadge, NoticeNote, LedgerButton, Markdown, useServer, GroundingBadge } from "./common";

const KINDS: { value: ConstraintKind; label: string }[] = [
  { value: "require_strong_consistency", label: "Require strong consistency" },
  { value: "require_sync_response", label: "Require a sync response" },
  { value: "avoid_cold_start", label: "Avoid cold starts" },
  { value: "avoid_high_lock_in", label: "Avoid high vendor lock-in" },
  { value: "limit_ops_effort", label: "Limit operations effort" },
  { value: "keep_component", label: "Keep this component" },
];
const kindLabel = (k: string) => KINDS.find((x) => x.value === k)?.label ?? k;

/** What became of a step, in the interface's words. */
const DECISION: Record<DecisionCode, string> = {
  BASE: "Starting point", KEPT_BEST: "Lowest cost so far", KEPT_CLOSEST: "Closest so far", NOT_CHEAPER: "Passes, but does not cost less", OVER_BUDGET: "Over budget",
  OVER_LATENCY: "Too slow", OVER_AWS_LIMIT: "Over an AWS limit", CAPACITY_INFEASIBLE: "Can't carry the traffic", NOT_FOUND: "No working size found",
  BREAKS_CONSTRAINT: "Breaks a rule", NEEDS_CONFIRMATION: "Needs your confirmation", ILLEGAL_STEP: "Not possible", DUPLICATE_TOPOLOGY: "Already tried",
};

function LedgerRow({ step: s, from, best }: { step: LedgerStep; from: Architecture; best: boolean }) {
  const muts = s.plan.map(parseMutationId);
  const changes = muts.every((m): m is Mutation => m !== null) ? describeSteps(from, muts) : s.plan;
  const names = new Map(from.nodes.map((n) => [n.id, n.label || n.id]));
  const plain = (t: string) => humanTiers(t).replace(/\b[a-z][a-z0-9_]*\d\b/g, (w) => names.get(w) ?? w);
  const reason = plain(s.reason);
  return (
    <li className={`rounded-lg border px-2.5 py-2 ${best ? "border-emerald-300 bg-emerald-50" : "border-slate-200"}`} title={[s.plan.join(", "), s.sizing, s.sizerClaim].filter(Boolean).join("\n")}>
      <div className="flex items-baseline gap-2">
        <span className="font-medium text-slate-800">{best ? "Best design" : DECISION[s.decision]}</span>
        {s.source === "llm" && <Badge tone="violet">AI suggestion</Badge>}
        <span className="ml-auto shrink-0 tabular-nums text-slate-700">{s.totalCost === null ? "" : money(s.totalCost, true)}</span>
      </div>
      <div className="mt-0.5 text-slate-600">{changes.length ? changes.map(humanTiers).join(", then ") : "The design as it is"}</div>
      {reason && !changes.map(humanTiers).includes(reason) && <div className="mt-0.5 text-[11px] text-slate-600">{reason}</div>}
    </li>
  );
}

/** The notes that belong beside the answer: which rules were read, and a rule that is broken or stands in the way. */
const NOTE = /^(?:Not met:|Blocked by a rule:|Read from your requirement:|No rule was read)/;

type Outcome = { result: ArchitectResult; label: AiLabel; rendered: string; aiRunId?: string; grounding?: GroundingReport; notice?: AiNotice; note?: string };

export function ArchitectPanel() {
  const arch = useStore((s) => s.arch);
  const { online } = useServer();
  const [constraints, setConstraints] = useState<QualConstraint[]>([]);
  const [hit, setHit] = useState(true);
  const [win, setWin] = useState(true);
  const [requirement, setRequirement] = useState("");
  const [sugg, setSugg] = useState<(ConstraintSuggestion & { label: AiLabel })[]>([]);
  /** rules read in the requirement that the user took away: they stay away until the text changes */
  const [skip, setSkip] = useState<string[]>([]);
  const nameOf = (id: string) => arch.nodes.find((n) => n.id === id)?.label || id;
  const said = useMemo(() => readRules(arch, requirement), [arch, requirement]);
  const limits = useMemo(() => statedLimits(requirement).words, [requirement]);
  const [suggBusy, setSuggBusy] = useState(false);
  const [kind, setKind] = useState<ConstraintKind>("require_strong_consistency");
  const [node, setNode] = useState("");
  const [busy, setBusy] = useState(false);
  const [doing, setDoing] = useState("");
  const [secs, setSecs] = useState(0);
  useEffect(() => { if (!busy) return; setSecs(0); const t = setInterval(() => setSecs((s) => s + 1), 1000); return () => clearInterval(t); }, [busy]);
  const stop = useRef(new AbortController());
  const [err, setErr] = useState<string | null>(null);
  const [out, setOut] = useState<Outcome | null>(null);
  const nodeId = arch.nodes.some((n) => n.id === node) ? node : arch.nodes[0]?.id ?? "";
  const key = (c: QualConstraint) => `${c.kind}:${c.node}`;
  const addConstraint = (c: QualConstraint) => setConstraints((cs) => (cs.some((x) => key(x) === key(c)) ? cs : [...cs, c]));

  const suggest = async () => {
    setSuggBusy(true); setErr(null);
    try {
      // without the server, also one that has just gone: the rules that code reads in the text
      const here = () => ({ label: "template" as const, suggestions: readRules(arch, requirement).constraints.map(({ quote, ...c }) => ({ ...c, reasonRendered: `"${quote}"` })) });
      const r = online ? await api.constraints(arch, requirement).catch((e) => { if (!isOffline(e)) throw e; return here(); }) : here();
      setSugg(r.suggestions.filter((s) => !constraints.some((c) => key(c) === key(s))).map((s) => ({ ...s, label: r.label })));
      // a kind of part that is ruled out is a rule about the whole design, so it is not in the list, but it is followed
      if (!r.suggestions.length && !limits.length) toast(rulesText(arch, readRules(arch, requirement)));
    } catch (e) { setErr(`Suggest constraints: ${errorText(e)}`); }
    finally { setSuggBusy(false); }
  };

  const runLocal = async (note?: string): Promise<Outcome> => {
    await new Promise((r) => setTimeout(r, 30));
    const result = await inBackground("architect", "architect", arch, constraints, { cacheHitRatio: hit, completionWindow: win }, requirement.trim() || undefined, skip);
    return { result, label: "baseline", rendered: result.explanation, note };
  };

  // the design the run started from: its steps are described against it, even after the best one is loaded
  const start = useRef(arch);
  const run = async () => {
    start.current = arch;
    setBusy(true); setErr(null); setOut(null); setDoing("");
    stop.current = new AbortController();
    try {
      if (!online) { setOut(await runLocal("The server is unreachable, so the deterministic Architect ran in your browser.")); return; }
      try {
        const r = await api.architectJob({ architecture: arch, constraints: constraints.filter((c) => arch.nodes.some((n) => n.id === c.node)), assumptions: { cacheHitRatio: hit, completionWindow: win }, requirement: requirement.trim() || undefined, skipRules: skip }, setDoing, stop.current.signal);
        setOut({ result: r.result, label: r.label, rendered: r.rendered, aiRunId: r.aiRunId, grounding: r.grounding, notice: r.notice });
      } catch (e) {
        if (!isOffline(e)) throw e;
        setOut(await runLocal(`Server unavailable (${errorText(e)}): the deterministic Architect ran in your browser.`));
      }
    } catch (e) { setErr(errorText(e)); }
    finally { setBusy(false); }
  };

  useEffect(() => { if (out?.result.verdict === "FEASIBLE" && out.result.bestResult) setState({ cheapestFound: out.result.bestResult.runHash }); }, [out]);
  const text = useStore((s) => s.architectText), box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!text) return; const t = setTimeout(() => { box.current?.focus(); setState({ architectText: false }); }, 50); return () => clearTimeout(t); }, [text]);
  const auto = useStore((s) => s.architectAsk);
  useEffect(() => { if (auto) { setState({ architectAsk: false }); if (!busy) void run(); } }, [auto]); // eslint-disable-line react-hooks/exhaustive-deps

  const r = out?.result;
  /** the best design is the one it started from */
  const same = !!r?.bestResult && r.verdict === "FEASIBLE" && r.start.verdict === "FEASIBLE" && r.bestResult.runHash === r.start.runHash;
  /** the sizes that differ from the starting design, part by part */
  const resized = (r?.best && start.current ? r.best.nodes.flatMap((n) => {
    const o = start.current!.nodes.find((x) => x.id === n.id);
    if (!o || o.type !== n.type) return [];
    const tier = (x: typeof n) => tierLabel(x.tier.instanceSize).split(/ · |: | \(/)[0], copies = (x: typeof n) => `${x.tier.replicas} cop${x.tier.replicas === 1 ? "y" : "ies"}`;
    if (tier(o) !== tier(n)) return [`Resize ${n.label || n.id} from ${tier(o)}, ${copies(o)} to ${tier(n)}, ${copies(n)}`];
    return o.tier.replicas !== n.tier.replicas ? [`Run ${n.label || n.id} on ${copies(n)} instead of ${o.tier.replicas}`] : [];
  }) : []);
  const limFig = (id: string | undefined | null) => (id ? r?.bestResult?.figures[id] ?? r?.start.figures[id] : undefined);
  return (
    <div className="space-y-3 p-4">
      <div className="text-sm text-slate-600">Tries other sizes and other components, checks each with the engine, and shows the lowest-cost design that passes and how it was found.</div>

      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={busy || arch.nodes.length === 0} onClick={run}>Find the lowest-cost design</Button>
        {busy && <><Spinner label={`${doing || "Trying changes, and sizing each"}… ${secs} s`} /><Button size="xs" variant="ghost" onClick={() => { stop.current.abort(); stopBackground("architect"); }}>Stop</Button></>}
      </div>
      {busy && secs >= 5 && <p className="text-xs text-slate-600">{arch.nodes.length > 20 ? `With ${arch.nodes.length} components there are many changes to try, so this can take up to a minute.` : "Still trying changes."} You can keep editing. The result is for the design as it was when you started.</p>}
      <Disclosure openWhen={text} label={`Requirements${constraints.length ? ` (${constraints.length} rule${constraints.length > 1 ? "s" : ""})` : ""}`}>
      <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 p-2 text-xs">
        <div className="mb-1 font-semibold text-slate-700">Limits (set under Traffic)</div>
        <div>Budget: <b>{arch.constraints.budgetMonthlyUSD === null ? "none" : money(arch.constraints.budgetMonthlyUSD, true)}</b> · Latency: <b>{arch.constraints.maxLatencyMs === null ? "none" : `${arch.constraints.maxLatencyMs} ms`}</b> · Utilization limit: <b>{Math.round(utilizationLimit(arch) * 100)}%</b></div>
        <div className="mt-2 font-semibold text-slate-700">Allowed assumptions<Help topic="assumptions" /></div>
        <div className="flex flex-col gap-1">
          <Toggle label="A cache would answer as many reads as assumed (allows adding one)" checked={hit} onChange={setHit} />
          <Toggle label="Queued work may finish within the completion window (allows adding a queue)" checked={win} onChange={setWin} />
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 p-2 text-xs">
        <div className="mb-1 font-semibold text-slate-700">Rules</div>
        <textarea ref={box} className="h-16 w-full rounded-lg border border-slate-300 p-1.5 text-xs" placeholder="Optional requirement, e.g. Bookings must never be double-sold; we have a two-person ops team." value={requirement} aria-label="Requirement in your own words" onChange={(e) => { setRequirement(e.target.value); setSkip([]); }} />
        <Button size="xs" disabled={suggBusy || !requirement.trim()} onClick={suggest}>Find the rules in this text</Button>
        {suggBusy && <Spinner />}
        {sugg.length > 0 && (
          <div className="mt-2 space-y-1">
            <div className="text-[11px] text-slate-600">Found in your text. Each one counts unless you remove it:</div>
            {sugg.map((s, i) => (
              <div key={i} className="rounded-lg bg-amber-50 p-2">
                <div><b>{kindLabel(s.kind)}</b> on {nameOf(s.node)}</div>
                {(s.reasonRendered ?? s.reason) && <Markdown text={s.reasonRendered ?? s.reason ?? ""} className="text-[11px]" />}
                <div className="mt-1 flex items-center gap-1"><span className="mr-auto"><LabelBadge label={s.label} /></span>
                <Button size="xs" onClick={() => { addConstraint({ kind: s.kind, node: s.node, reason: s.reason }); setSugg((x) => x.filter((_, k) => k !== i)); }}>Confirm</Button>
                <Button size="xs" variant="ghost" onClick={() => { setSkip((x) => [...x, key(s)]); setSugg((x) => x.filter((_, k) => k !== i)); }}>Remove</Button></div>
              </div>
            ))}
          </div>
        )}
        {limits.length > 0 && <div data-testid="limits-read" className="mt-1.5 text-[11px] text-slate-600">Limits in your text, used instead of the design's own: {limits.join("; ")}.</div>}
        {sugg.length > 0 && said.refuse.length + said.unread.length > 0 && <div className="mt-1 text-[11px] text-slate-600">{rulesText(arch, { ...said, constraints: [], resizeOnly: false }).replace("Read from your requirement: no", "Also followed: no")}</div>}
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <Select<ConstraintKind> ariaLabel="Rule" value={kind} onChange={setKind} options={KINDS} />
          <Select ariaLabel="Component" value={nodeId} onChange={setNode} options={arch.nodes.map((n) => ({ value: n.id, label: n.label || n.id }))} />
          <Button size="xs" disabled={!nodeId} onClick={() => addConstraint({ kind, node: nodeId })}>Add</Button>
        </div>
        {constraints.length > 0 ? (
          <ul className="mt-2 space-y-0.5">
            {constraints.map((c) => (
              <li key={key(c)} className="flex items-center gap-2">
                <Badge tone="blue">confirmed</Badge><span className="flex-1">{kindLabel(c.kind)} on {nameOf(c.node)}</span>
                <Button size="xs" variant="ghost" aria-label={`Remove the rule ${kindLabel(c.kind)} on ${nameOf(c.node)}`} onClick={() => { setSkip((x) => [...x, key(c)]); setConstraints((cs) => cs.filter((x) => key(x) !== key(c))); }}>✕</Button>
              </li>
            ))}
          </ul>
        ) : <div className="mt-1 text-[11px] text-slate-600">No rules yet.</div>}
      </div>
      </div>
      </Disclosure>
      {err && <ErrorNote>{err}</ErrorNote>}

      {out && r && (
        <div className="space-y-2">
          {out.note && <InfoNote tone="amber">{out.note}</InfoNote>}
          <NoticeNote notice={out.notice} />
          <div className="flex flex-wrap items-center gap-2">
            <VerdictBadge verdict={r.verdict} size="lg" />
            <LabelBadge label={out.label} />
            {out.grounding && <GroundingBadge g={out.grounding} />}
            {r.proof === "workload" && <Badge tone="red">proven by the workload</Badge>}
            <span className="ml-auto"><LedgerButton id={out.aiRunId} /></span>
          </div>
          <div data-testid="before-after" className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-xl bg-slate-50 p-3"><div className="text-slate-600">Your design</div><div className="mt-0.5 text-sm font-semibold"><Num pv={r.start.monthlyCost} /></div><div className="mb-1 text-slate-600">Latency <Num pv={r.start.latency.mean} /></div><VerdictBadge verdict={r.start.verdict} /></div>
            {r.bestResult && <div className="rounded-xl bg-indigo-50 p-3"><div className="text-slate-600">{r.verdict === "FEASIBLE" ? "Best design found" : "Closest design found"}</div><div className="mt-0.5 text-sm font-semibold"><Num pv={r.bestResult.monthlyCost} /></div><div className="mb-1 text-slate-600">Latency <Num pv={r.bestResult.latency.mean} /></div><VerdictBadge verdict={r.bestResult.verdict} />{r.start.verdict !== "INVALID" && !same && <div className="mt-1 font-medium text-slate-900" data-testid="saving">{signed(compare(r.start, r.bestResult).cost.delta.value, "usd_per_month")}</div>}</div>}
          </div>
          {r.verdict === "INFEASIBLE" && r.limiting && (
            <div className="rounded-xl bg-rose-50 p-3 text-xs text-rose-800">
              <div className="font-semibold">Limiting factor: {({ capacity: "too much traffic for a component", drain: "a backlog that clears too late", budget: "the budget", latency: "the latency limit", limits: "an AWS limit" } as Record<string, string>)[r.limiting.check] ?? r.limiting.check}</div>
              {limFig(r.limiting.figure) && <div className="mt-0.5"><Num pv={limFig(r.limiting.figure)} />{limFig(r.limiting.limit) && <> against a limit of <Num pv={limFig(r.limiting.limit)} /></>}</div>}
              {r.limiting.component && <div className="mt-0.5">The component to look at: <b>{(r.best ?? arch).nodes.find((n) => n.id === r.limiting!.component)?.label || r.limiting.component}</b>{limFig(r.limiting.componentFigure) && <>, <Num pv={limFig(r.limiting.componentFigure)} /></>}</div>}
            </div>
          )}
          {(r.notes ?? []).filter((n) => NOTE.test(n)).map((n) => <p key={n} role={n.startsWith("Read") ? undefined : "alert"} className={`rounded-xl p-3 text-xs leading-relaxed ${n.startsWith("Read") ? "bg-slate-50 text-slate-700" : "bg-amber-50 text-amber-900"}`}>{humanTiers(n)}</p>)}
          {(r.changes.length > 0 || resized.length > 0) && !same && <div className="text-xs font-semibold text-slate-900">What changes</div>}
          {(r.changes.length > 0 || resized.length > 0) && !same && <ul data-testid="what-changes" className="list-disc space-y-0.5 pl-5 text-xs">{r.changes.map((c, i) => <li key={i}>{humanTiers(c)}</li>)}{resized.map((c) => <li key={c}>{c}</li>)}</ul>}
          {r.best && same ? <p className="rounded-lg bg-emerald-50 px-3 py-2.5 text-[13px] text-emerald-950"><b className="font-semibold">Your design is already the cheapest one found.</b> No change is needed.</p> : r.best && (
            <div className="flex flex-wrap gap-2">
              <Button size="xs" variant="primary" onClick={() => { applyDesign(r.best!); toast("Loaded the Architect's design."); }}>Load {r.verdict === "FEASIBLE" ? "best" : "closest"} design</Button>
              <Button size="xs" onClick={() => sendToCompare("Architect design", r.best!)}>Compare</Button>
              {r.bestResult && <Button size="xs" onClick={() => setState({ overlay: { label: "Architect design", result: r.bestResult!, arch: r.best! } })}>Show on canvas</Button>}
            </div>
          )}
          <Disclosure label="Why this design"><Markdown text={humanTiers(out.rendered)} /></Disclosure>
          <Disclosure label="Search history" count={designsTried(r.ledger)}>
            <p className="mb-2 text-xs text-slate-600">{designsTried(r.ledger)} designs sized{r.ledger.length > designsTried(r.ledger) ? `; ${r.ledger.length - designsTried(r.ledger)} more were refused or led to a design already tried` : ""}. Stopped by: {r.stoppedBy.replace(/_/g, " ")}.</p>
            <ol className="space-y-1.5 text-xs">
              {r.ledger.map((s) => <LedgerRow key={s.step} step={s} from={start.current} best={s.step === r.bestStep} />)}
            </ol>
          </Disclosure>
        </div>
      )}
    </div>
  );
}
