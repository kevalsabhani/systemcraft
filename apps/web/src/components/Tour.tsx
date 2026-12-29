// Guided tour: a spotlight on one part of the screen at a time, with a short card beside it. Some steps act things out
// (open the panel, run the stress test at 3×) so the visitor sees each feature working, then put it back.
// Starts from the welcome card on a first visit, and any time from the Help page. Esc closes; arrow keys step.
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { getState, select, setState, useStore } from "../store";

interface Step {
  target?: string;
  title: string;
  body: string;
  /** the target can be used while the step is on screen */
  tryIt?: boolean;
  /** where the card goes when the usual places would cover what the step is about */
  corner?: boolean;
  /** run when the step is entered */
  enter?: () => void;
}

const firstNode = () => document.querySelector<HTMLElement>(".react-flow__node");

const STEPS: Step[] = [
  {
    target: "node",
    title: "Each card is one part of the system",
    body: "The bar shows its utilization at peak: green is healthy, amber is near capacity, red is over capacity. Below are its monthly cost and its latency. Select a card to change its size.",
    enter: () => setState({ stress: null, prove: false, overlay: null }),
  },
  {
    target: "workload",
    title: "Set the traffic",
    body: "Enter the expected traffic, your budget and your latency limit. The figures update at once.",
  },
  {
    target: "panel",
    title: "Read the result",
    body: "See whether the design passes and why, and what drives cost and latency. Select any figure to see how it was calculated.",
    enter: () => { select(null); setState({ panelOpen: true, tab: "results", stress: null, overlay: null }); },
  },
  {
    target: "stress-card",
    title: "Find the limit",
    body: "This is three times the normal traffic. Components over capacity turn red, and the card lists the changes they need. Drag the slider to try other levels.",
    tryIt: true,
    corner: true, // the design above the stress card is what turns red: the card stands over the side panel instead
    enter: () => setState({ panelOpen: window.innerWidth >= 1024, tab: "results", prove: false, stress: 3 }),
  },
  {
    target: "panel",
    title: "Improve the design",
    body: "Scenarios tests a change without altering your design. Optimize finds a design that costs less or is more reliable. AI Advisor answers questions, and quotes only calculated figures.",
    enter: () => setState({ stress: null, overlay: null, panelOpen: true, tab: "advise", improve: "home" }),
  },
];

export const TOUR_SEEN_KEY = "systemcraft.tour.v1";

function findTarget(t: string | undefined): HTMLElement | null {
  if (!t) return null;
  if (t === "node") return firstNode();
  return document.querySelector<HTMLElement>(`[data-tour="${t}"]`);
}

const PAD = 8;
const CARD_W = 340;

export function Tour() {
  const step = useStore((s) => s.tour);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [vw, setVw] = useState(() => (typeof window === "undefined" ? 1280 : window.innerWidth));
  const [vh, setVh] = useState(() => (typeof window === "undefined" ? 800 : window.innerHeight));
  const s = step !== null ? STEPS[Math.min(step, STEPS.length - 1)] : null;

  const end = useCallback(() => {
    setState({ tour: null, stress: null, prove: false, selection: null, tab: "results", overlay: getState().overlay?.label.includes("normal traffic") ? null : getState().overlay });
    try { localStorage.setItem(TOUR_SEEN_KEY, "1"); } catch { /* private mode */ }
  }, []);
  const go = useCallback((d: number) => {
    const cur = getState().tour;
    if (cur === null) return;
    const next = cur + d;
    if (next < 0) return;
    if (next >= STEPS.length) { end(); return; }
    setState({ tour: next });
  }, [end]);

  // act out the step
  useEffect(() => { if (s?.enter) s.enter(); }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // follow the target while it settles (panels animate in, the canvas fits its view)
  useLayoutEffect(() => {
    if (!s) return;
    let raf = 0, n = 0;
    const measure = () => {
      setVw(window.innerWidth); setVh(window.innerHeight);
      const el = findTarget(s.target);
      setRect(el ? el.getBoundingClientRect() : null);
      if (++n < 40) raf = requestAnimationFrame(measure);
    };
    measure();
    const onResize = () => { n = 0; measure(); };
    window.addEventListener("resize", onResize);
    // a target that grows (the stress card once its fix is worked out) keeps its outline
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    const el = findTarget(s?.target);
    if (el) ro?.observe(el);
    return () => { ro?.disconnect(); cancelAnimationFrame(raf); window.removeEventListener("resize", onResize); };
  }, [s]);

  useEffect(() => {
    if (step === null) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); end(); }
      else if (e.target instanceof HTMLInputElement) return; // the arrows move the slider
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  }, [step, go, end]);

  if (step === null || !s) return null;

  const hole = rect && s.target ? { x: rect.left - PAD, y: rect.top - PAD, w: rect.width + PAD * 2, h: rect.height + PAD * 2 } : null;
  // card placement: below the target, else above, else to the side; centred when there is no target
  let cardStyle: React.CSSProperties;
  if (s.corner) {
    cardStyle = { right: 28, top: 140 };
  } else if (!hole) {
    cardStyle = { left: 24, bottom: 96 }; // the design stays in view above it
  } else {
    const below = hole.y + hole.h + 12, above = hole.y - 12;
    const left = Math.min(Math.max(16, hole.x + hole.w / 2 - CARD_W / 2), vw - CARD_W - 16);
    if (vh - below > 220) cardStyle = { left, top: below };
    else if (above > 220) cardStyle = { left, bottom: vh - above };
    else if (hole.x > CARD_W + 28) cardStyle = { left: hole.x - CARD_W - 12, top: Math.min(Math.max(16, hole.y), vh - 260) };
    else cardStyle = { left: Math.min(hole.x + hole.w + 12, vw - CARD_W - 16), top: Math.min(Math.max(16, hole.y), vh - 260) };
  }

  return (
    <div className="fixed inset-0 z-[70] print:hidden" role="dialog" aria-modal="true" aria-label={`Tour, step ${step + 1} of ${STEPS.length}: ${s.title}`}>
      {/* dim everything except the spotlight; clicks outside the card are absorbed */}
      {hole ? (
        <div
          className="pointer-events-none absolute rounded-2xl transition-all duration-300 ease-out"
          style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h, boxShadow: "0 0 0 9999px rgba(30,27,75,0.38), 0 0 0 2px rgba(165,180,252,0.95), 0 0 32px 4px rgba(129,140,248,0.45)" }}
        />
      ) : <div className="absolute inset-0 bg-indigo-950/20" />}
      {/* a step that asks for something to be tried leaves its target open to the pointer */}
      <div className="absolute inset-0" onMouseDown={(e) => e.preventDefault()} style={hole && s.tryIt ? { clipPath: `path(evenodd, "M0 0H${vw}V${vh}H0Z M${hole.x} ${hole.y}h${hole.w}v${hole.h}h${-hole.w}Z")` } : undefined} />

      <div key={step} className="sc-pop absolute w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white/[0.97] p-4 shadow-[0_20px_60px_-15px_rgba(15,23,42,0.18),inset_0_1px_0_rgba(255,255,255,0.8)] transition-all duration-300 ease-out" style={cardStyle}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-indigo-600">Step {step + 1} of {STEPS.length}</span>
          <button className="text-[11px] font-medium text-slate-600 hover:text-slate-800" onClick={end}>Skip tour</button>
        </div>
        <h3 className="mt-1.5 text-[15px] font-semibold text-slate-900">{s.title}</h3>
        <p className="mt-1 text-[13px] leading-relaxed text-slate-600">{s.body}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <div className="flex gap-1" aria-hidden>
            {STEPS.map((_, i) => <span key={i} className={`h-1.5 rounded-full transition-all ${i === step ? "w-4 bg-indigo-500" : i < step ? "w-1.5 bg-indigo-200" : "w-1.5 bg-slate-300"}`} />)}
          </div>
          <div className="flex gap-1.5">
            {step > 0 && <button className="rounded-lg px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100" onClick={() => go(-1)}>Back</button>}
            <button className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-slate-800" onClick={() => go(1)} autoFocus>
              {step === STEPS.length - 1 ? "Done" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
