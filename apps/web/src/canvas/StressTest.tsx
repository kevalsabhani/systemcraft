// Live traffic slider: drag the peak from 1× to 10× normal traffic and the canvas re-colours as parts fill up.
// It shows how far the design holds, which part gives way first, and (on release) the cheapest resize that copes.
// Every figure is an engine run of the design with only the peak multiplier changed.
import { useEffect, useRef, useState } from "react";
import { Panel } from "@xyflow/react";
import { surge, type highestPeak, type SurgeResult } from "@systemcraft/engine";
import { usePanelSpace, useWindowWidth } from "../panelSpace";
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { applyDesign, getState, safeRun, setState, STRESS_LABEL, toast, trySurge, useStore } from "../store";
import { GLASS } from "../components/kit";
import { inBackground } from "../background";
import { Icon } from "../components/Icon";
import { CheaperNote } from "../components/CheaperNote";
import { ChangeList } from "../components/FixCard";
import { billedLess, costAgainst, healthStyle, limitNodeIds, missedLimits, money, overloadedRun, signed } from "../format";
import { numberFormat } from "../format";

const LEVELS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9, 10];
const LABEL = STRESS_LABEL;
const FIXED = ", fixed";

const fmtK = (k: number) => `${numberFormat(1).format(k)}×`;
/** Load checks only: capacity and backlog drain. Budget and latency limits are shown by the verdict in the top bar. */
const overloaded = overloadedRun;
const limitOf = (r: EngineResult): { name: string; does: string; many: boolean } | null => {
  const c = r.checks.find((x) => (x.id === "capacity" || x.id === "drain") && !x.passed && x.limiting?.nodeId);
  const id = c?.limiting?.nodeId ?? [...limitNodeIds(r)][0], first = r.nodes.find((n) => n.nodeId === id);
  if (!first) return null;
  if (c?.id === "drain") return { name: first.label, does: "can no longer clear its backlog in time", many: false };
  // parts that are as full as each other run out together
  const level = r.nodes.filter((n) => n === first || (n.health === "critical" && n.utilisation?.value != null && Math.abs(n.utilisation.value - (first.utilisation?.value ?? 0)) < 0.05)).map((n) => n.label);
  return { name: level.length > 1 ? `${level.slice(0, -1).join(", ")} and ${level[level.length - 1]}` : first.label, does: level.length > 1 ? "run out of capacity first" : "runs out of capacity first", many: level.length > 1 };
};

/** Opens the stress test at the design's own peak. Sits beside Add component. */
export function StressButton() {
  const open = useStore((s) => s.stress !== null);
  const arch = useStore((s) => s.arch);
  const broken = useStore((s) => s.result.verdict === "INVALID");
  if (open) return null;
  return (
    <button data-tour="stress" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-800 hover:border-slate-400 disabled:opacity-50" onClick={() => setState({ ...(window.innerWidth < 1024 ? { panelOpen: false } : {}), stress: arch.workload.peakMultiplier ?? 1, tab: "results" /* another tool's totals beside the card's would be two answers at once */ }) /* on a small screen the panel would cover the card */} disabled={arch.nodes.length === 0 || broken} title={broken ? "Fix the errors listed in the Summary first" : "Raise the traffic to see which component reaches its capacity first"}>
      <Icon name="pulse" size={15} /> Stress test
    </button>
  );
}

export function StressTest() {
  const arch = useStore((s) => s.arch);
  const overlay = useStore((s) => s.overlay);
  const stress = useStore((s) => s.stress);
  const today = useStore((s) => s.result);
  const open = stress !== null;
  const k = stress ?? arch.workload.peakMultiplier ?? 1;
  const setOpen = (v: boolean) => { if (!v) setState({ stress: null }); };
  const setK = (v: number) => setState({ stress: v });
  const [fix, setFix] = useState<{ k: number; r: SurgeResult } | null>(null);
  const [fixBusy, setFixBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const active = open && !!overlay?.label.includes(LABEL);
  /** the canvas shows the resized design: keep the fix (and its Apply button) on screen */
  const viewingFix = active && !!overlay?.label.endsWith(FIXED);

  // how far the design holds, worked out off the page: on a large design it takes longer than a frame
  const [scan, setScan] = useState<{ arch: Architecture; r: ReturnType<typeof highestPeak> } | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    inBackground("holds", "holds", arch).then((r) => { if (live) setScan({ arch, r }); }).catch(() => {});
    return () => { live = false; };
  }, [arch, open]);

  const show = (level: number) => {
    // the overlay carries the surged design too, so Prove it works out the figures at this traffic level
    const surged = surge(getState().arch, level);
    const r = safeRun(surged, { skipReliability: true });
    setState({ overlay: { label: `${fmtK(level)}${LABEL}`, result: r, arch: surged, editable: true } });
    return r;
  };

  const shown = active ? overlay!.result : null;
  const breaks = !!shown && (viewingFix || overloaded(shown));

  // the cheapest resize that copes, worked out once the slider rests
  useEffect(() => {
    if (viewingFix) return;
    if (!active || !breaks) { setFix(null); return; }
    let live = true;
    setFixBusy(true);
    const t = setTimeout(() => {
      inBackground("stress", "surge", getState().arch, k)
        .then((r) => { if (live) setFix({ k, r }); })
        .catch(() => { if (live) setFix(null); })
        .finally(() => { if (live) setFixBusy(false); });
    }, playing ? 10_000 : 250);
    return () => { live = false; clearTimeout(t); setFixBusy(false); };
  }, [active, breaks, k, playing, arch, viewingFix]);

  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  // closed from elsewhere (the tour, "Back to design"): stop the Play timer so it cannot reopen the card
  useEffect(() => {
    if (stress === null && timer.current) { clearInterval(timer.current); timer.current = null; setPlaying(false); }
  }, [stress]);
  // show the chosen level on the canvas, also when the tour sets it or the design changes
  useEffect(() => { if (stress !== null) show(stress); }, [stress, arch]); // eslint-disable-line react-hooks/exhaustive-deps

  // Escape closes the card; the design refits when the card grows, so that it never covers the parts it is about
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[role=dialog]")) stop(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = cardRef.current;
    if (!open || !el || typeof ResizeObserver === "undefined") return;
    let tall = 0, t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      if (el.offsetHeight <= tall + 16) return;
      tall = el.offsetHeight;
      clearTimeout(t);
      t = setTimeout(() => setState((s) => ({ fitNonce: s.fitNonce + 1 })), 120);
    });
    ro.observe(el);
    return () => { clearTimeout(t); ro.disconnect(); };
  }, [open]);

  const stop = () => { if (timer.current) clearInterval(timer.current); setPlaying(false); setOpen(false); setFix(null); if (getState().overlay?.label.includes(LABEL)) setState({ overlay: null }); };
  const move = (v: number) => setK(v);
  const play = () => {
    if (timer.current) clearInterval(timer.current);
    let i = 0;
    setPlaying(true);
    move(LEVELS[0]);
    timer.current = setInterval(() => {
      i += 1;
      if (i >= LEVELS.length) { clearInterval(timer.current!); timer.current = null; setPlaying(false); return; }
      move(LEVELS[i]);
    }, 450);
  };

  const vw = useWindowWidth(), space = usePanelSpace();
  if (!open) return null;
  // on a wide screen the fix sits beside the slider, so the card stays low and the design stays in view. The width depends
  // on the screen alone: a card that changed it at the level where the design breaks would move the slider under the pointer
  const wide = vw - space >= 900;

  const found = LEVELS.findIndex((l) => l >= k);
  const idx = found < 0 ? LEVELS.length - 1 : found;
  // with a peak set, copies only the peak needs are billed by the hour, which can make more traffic look cheaper than
  // today: the cost then stays the one with every copy on all month, as today's is, and a note gives the other
  const like = !!shown && !viewingFix && billedLess(today, shown);
  const cost = (like ? shown?.costAlways.value : shown?.monthlyCost.value) ?? null;
  const against = fix && fix.k === k ? costAgainst(today, fix.r.scaled.result) : null, extra = against?.value ?? null;
  const fixCost = against ? (against.kept ? fix!.r.scaled.result.costAlways : fix!.r.scaled.result.monthlyCost).value : null;
  return (
    <Panel position="bottom-center" style={{ marginBottom: 14, left: `calc(50% - ${space / 2}px)` }} /* the middle of the canvas that the panel leaves free */>
      <div ref={cardRef} data-tour="stress-card" className={`sc-rise rounded-2xl p-4 ${GLASS} max-sm:max-h-[46dvh] max-sm:overflow-y-auto max-sm:overscroll-contain`} /* on a phone it scrolls, so that the design stays in view above it */ style={{ width: `min(${wide ? 860 : 520}px, calc(100vw - 2rem - ${space}px))` }}>
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-semibold text-slate-900">Stress test</div>
            <div className="text-xs text-slate-600"><span className="max-sm:hidden">Drag to raise the peak traffic. </span><button className="font-medium text-indigo-700 hover:underline" onClick={() => { stop(); if (k > 1) trySurge(k); else setState({ panelOpen: true, tab: "scenarios", whatIf: "surge" }); }}>Compare costs{k > 1 ? ` at ${fmtK(k)}` : ""} instead</button></div>
          </div>
          <div className="flex items-center gap-1">
            <button className="whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-40" onClick={play} disabled={playing}>{playing ? "Playing…" : "▶ Play 1× to 10×"}</button>
            <button className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-700" onClick={stop} aria-label="Close the stress test" title="Close"><Icon name="close" size={15} /></button>
          </div>
        </div>

        <div className={wide ? "grid grid-cols-2 gap-5" : ""}>
        <div>
        <div className="mt-4 flex items-center gap-3">
          <span className="w-10 text-right text-lg font-semibold tabular-nums text-slate-900">{fmtK(k)}</span>
          <div className="relative flex-1">
            <input
              type="range" min={0} max={LEVELS.length - 1} step={1} value={idx}
              onChange={(e) => move(LEVELS[Number(e.target.value)])}
              className="w-full accent-indigo-500"
              aria-label="Peak traffic, as a multiple of normal traffic"
            />
            {/* the steps are not evenly spaced in traffic, so each label sits under its own step (8 px: half the thumb) */}
            <div className="relative mt-0.5 h-3.5 text-[10px] text-slate-600">{LEVELS.map((l, i) => [1, 2, 3, 5, 10].includes(l) && <span key={l} className="absolute -translate-x-1/2" style={{ left: `calc(8px + ${i / (LEVELS.length - 1)} * (100% - 16px))` }}>{l}×</span>)}</div>
          </div>
        </div>

        {shown && (
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-slate-50 px-2 py-2"><div className="text-[11px] text-slate-600">Capacity</div><div className={`text-[13px] font-semibold ${overloaded(shown) ? "text-rose-700" : "text-emerald-700"}`}>{overloaded(shown) ? "Overloaded" : "Supported"}</div></div>
            <div className="rounded-xl bg-slate-50 px-2 py-2"><div className="text-[11px] text-slate-600">Monthly cost</div><div className="text-[13px] font-semibold tabular-nums text-slate-900">{cost === null ? "–" : money(cost, true)}</div></div>
            <div className="rounded-xl bg-slate-50 px-2 py-2"><div className="text-[11px] text-slate-600">Latency</div><div className="text-[13px] font-semibold tabular-nums text-slate-900">{shown.latency.mean.value === null ? "Overloaded" : `${shown.latency.mean.value.toLocaleString("en-US")} ms`}</div></div>
          </div>
        )}

        <p className="mt-3 text-xs leading-relaxed text-slate-600">
          {scan?.arch !== arch ? "Calculating the highest traffic it supports…"
            : !scan.r.first ? <>The design handles up to 10× normal traffic.</>
            : scan.r.holds === null ? <>The design is overloaded even at normal traffic{limitOf(scan.r.first.result) ? <>: <b className="text-slate-900">{limitOf(scan.r.first.result)!.name}</b> {limitOf(scan.r.first.result)!.many ? "are" : "is"} the limit</> : null}.</>
            : <>Handles up to <b className="text-slate-900">{numberFormat(2).format(scan.r.holds)}×</b> normal traffic. Above that, {limitOf(scan.r.first.result) ? <><b className="text-slate-900">{limitOf(scan.r.first.result)!.name}</b> {limitOf(scan.r.first.result)!.does}</> : <>the design is overloaded</>}.</>}
        </p>

        {shown?.nodes.some((n) => n.health === "saturated_draining") && <p className="mt-2 flex items-start gap-1.5 text-xs leading-relaxed text-slate-600"><span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: healthStyle("saturated_draining").hex }} />Blue components build up a backlog at the peak and clear it afterwards.</p>}
        {shown && !viewingFix && <CheaperNote arch={arch} k={k} today={today} asIs={fix && fix.k === k ? fix.r.unscaled : shown} resized={fix && fix.k === k && fix.r.survives ? fix.r.scaled.result : undefined} />}

        </div>
          <div data-testid="stress-fix" className={`mt-3 min-h-[7.5rem] self-start rounded-xl border border-slate-200 p-3 ${breaks ? "bg-indigo-100/40" : "bg-slate-50"}`}>
            {!breaks ? <><div className="text-xs font-medium text-slate-900">No change needed at {fmtK(k)}</div><p className="mt-1 text-xs leading-relaxed text-slate-600">Every component handles this traffic. At a higher level, the changes it needs are listed here.</p></>
              : fixBusy && !fix ? <div className="text-xs text-slate-600">Calculating the changes it needs…</div>
              : fix && fix.k === k ? (fix.r.survives ? (
                <>
                  <div className="text-xs font-medium text-slate-900">Suggested fix at {fmtK(k)}</div>
                  <ChangeList mutations={fix.r.scaled.mutations} arch={getState().arch} />
                  <div className="mt-1 text-xs text-slate-700">Total {fixCost === null ? "–" : money(fixCost, true)}{extra !== null ? <> ({signed(extra, "usd_per_month")} against today{against?.kept ? ", with every replica on all month" : ""})</> : null}.</div>
                  {!fix.r.passes && <div className="mt-1 text-xs font-medium text-rose-700">This carries the load but misses {missedLimits(fix.r.scaled.result, getState().arch)}. No resize that meets every limit was found.</div>}
                  <div className="mt-2 flex gap-2">
                    <button className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800" onClick={() => { applyDesign(fix.r.scaled.architecture); setOpen(false); toast(`Applied the fix sized for ${fmtK(k)} normal traffic, and set the peak to ${fmtK(k)} normal traffic so the total matches this card. Ctrl+Z undoes it.`); }}>Apply fix</button>
                    <button className="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-white" onClick={() => viewingFix ? show(k) : setState({ overlay: { label: `${fmtK(k)}${LABEL}${FIXED}`, result: fix.r.scaled.result, arch: fix.r.scaled.architecture } })}>{viewingFix ? "View as is" : "View fixed design"}</button>
                  </div>
                </>
              ) : <div className="text-xs text-rose-700">Resizing alone is not enough at {fmtK(k)}. It needs a different type of component.<button className="mt-2 block rounded-lg bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800" onClick={() => { stop(); setState({ panelOpen: true, tab: "scenarios", whatIf: "swap" }); }}>Swap a component</button></div>)
              : null}
          </div>
        </div>
      </div>
    </Panel>
  );
}
