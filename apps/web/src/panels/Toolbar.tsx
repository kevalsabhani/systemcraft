import { useEffect, useRef, useState } from "react";
import { stamped } from "@systemcraft/knowledge";
import { getState, setState, shareUrl, toast, updateArch, useStore, undo, redo } from "../store";
import { Button, VerdictBadge } from "../components/ui";
import { Icon } from "../components/Icon";
import { WorkloadChip } from "./WorkloadDock";
import { GLASS } from "../components/kit";
import { Num } from "../components/Num";
import { SaveButton } from "./Account";
import { captureCanvasPng, dataUrlToBlob, withCaption } from "../picture";
import { copyText, billedLess, money, VERDICT_WORD, download, gapOf, unfinished, unusedParts, verdictText } from "../format";

function useClickAway(open: boolean, setOpen: (v: boolean) => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open, setOpen]);
  return ref;
}

function MenuItem({ label, hint, onClick }: { label: string; hint?: string; onClick: () => void }) {
  return (
    <button className="block w-full px-3.5 py-1.5 text-left text-[13px] text-slate-800 hover:bg-slate-100" onClick={onClick}>
      {label}{hint && <span className="block text-xs text-slate-600">{hint}</span>}
    </button>
  );
}

/** The design as a file. */
function DownloadMenu({ onPng, onJson }: { onPng: () => void; onJson: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useClickAway(open, setOpen);
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <div className="relative" ref={ref}>
      <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>Download</Button>
      {open && (
        <div className={`sc-pop absolute right-0 top-full z-50 mt-3 w-60 overflow-hidden rounded-2xl py-1 max-sm:-right-16 ${GLASS}`}>
          <MenuItem label="Design file" hint="JSON, to open again or share" onClick={pick(onJson)} />
          <MenuItem label="Picture" hint="PNG, with the main figures" onClick={pick(onPng)} />
        </div>
      )}
    </div>
  );
}

export function Toolbar() {
  const headerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = headerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const set = () => document.documentElement.style.setProperty("--sc-header-h", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const arch = useStore((s) => s.arch);
  const result = useStore((s) => s.result);
  const shown = useStore((s) => s.overlay?.result ?? s.result);
  const misses = (id: string) => shown.checks.some((c) => c.id === id && !c.passed);
  const overlay = useStore((s) => s.overlay);
  const panelOpen = useStore((s) => s.panelOpen);
  const history = useStore((s) => s.history);
  const exportJson = () => {
    download(`${(arch.name ?? arch.id).replace(/[^a-z0-9_-]+/gi, "_")}.systemcraft.json`, JSON.stringify(stamped(arch), null, 2));
  };
  const exportPng = async () => {
    try {
      toast("Creating the image…");
      await new Promise((r) => setTimeout(r, 60)); // so that the message is on screen before the work starts
      const facts = result.nodes.length ? [VERDICT_WORD[result.verdict], money(result.monthlyCost.value, true), result.latency.mean.value === null ? "the backlog keeps growing" : `latency ${result.latency.mean.value.toLocaleString("en-US")} ms`, `${arch.workload.rps.toLocaleString("en-US")} requests a second${(arch.workload.peakMultiplier ?? 1) > 1 ? `, ${arch.workload.peakMultiplier}× at the peak` : ""}`] : [];
      const url = await withCaption(await captureCanvasPng(), arch.name ?? arch.id, facts.join(", "));
      // decoded here rather than with fetch(), which the page's CSP (connect-src 'self') refuses for data: URLs
      const blob = dataUrlToBlob(url);
      download(`${(arch.name ?? arch.id).replace(/[^a-z0-9_-]+/gi, "_")}-${result.runId}.png`, blob, "image/png");
      toast("The image is in your downloads.");
    } catch (e) {
      toast(`PNG export failed: ${(e as Error).message}`, "error");
    }
  };
  const share = async () => {
    const url = shareUrl(getState().arch);
    const ok = await copyText(url);
    toast(ok ? "Link copied. Anyone who has it can open this design." : "The link is in the address bar: copy it from there.");
  };
  const prov = arch.workload.peakProvisioning ?? "during_peak";

  return (
    <div ref={headerRef} data-tour="bar" role="region" aria-label="Design" className="relative isolate flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl py-1.5 pl-3 pr-2 print:hidden lg:h-14 lg:flex-nowrap lg:py-0">
      {/* the glass sits on its own layer, so the menus that open from this bar can blur the canvas too */}
      <div aria-hidden className={`pointer-events-none absolute inset-0 -z-10 rounded-2xl ${GLASS}`} />
      <div className="flex min-w-0 items-center gap-2.5">
        <input
          className="w-24 min-w-0 truncate rounded-md sm:w-40 border border-transparent bg-transparent px-1.5 py-1 text-sm font-medium text-slate-700 hover:border-slate-200 focus:border-indigo-400 focus:outline-none lg:w-52 xl:w-72"
          value={arch.name ?? ""}
          placeholder="Untitled design"
          onChange={(e) => updateArch((a) => { a.name = e.target.value; })}
          aria-label="Design name"
        />
        <WorkloadChip />
      </div>

      <div className="order-last mx-auto flex w-full min-w-0 flex-wrap items-center justify-center gap-x-6 gap-y-1 lg:order-none lg:w-auto lg:shrink-0 lg:flex-nowrap" data-tour="kpis">
        <span className="flex items-center gap-1.5" title={verdictText(shown)}>
          {!overlay && arch.nodes.length === 0
            ? <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">Empty design</span>
            : unfinished(shown, arch) ? <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600" title="Connect the components so that requests can reach them">Not connected yet</span>
            : <button className="rounded-full hover:brightness-95" onClick={() => { setState((s) => ({ panelOpen: true, selection: null, tab: "results", lookNonce: s.lookNonce + 1 })); requestAnimationFrame(() => document.querySelector("[aria-label=Checks]")?.scrollIntoView({ block: "center", behavior: "smooth" })); }} aria-label={`${VERDICT_WORD[shown.verdict]}: see why`}>{gapOf(shown) ? <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200" title={gapOf(shown)!.title}><span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />Incomplete</span>
              : <span className="flex items-center gap-1.5"><VerdictBadge verdict={shown.verdict} size="lg" />{unusedParts(shown).length > 0 && <span className="whitespace-nowrap text-[11px] font-medium text-amber-800">{unusedParts(shown).length} unused</span>}</span>}</button>}
        </span>
        <span className="flex flex-col leading-tight" title={billedLess(result, shown) ? "With every replica on all month, as today's are" : prov === "always" ? "Peak capacity billed all month" : "Extra capacity billed only during peaks"}>
          <span className="whitespace-nowrap text-[11px] text-slate-600">Estimated cost</span>
          <span className={`whitespace-nowrap text-[15px] font-semibold tabular-nums ${misses("budget") ? "text-rose-700" : "text-slate-900"}`}>{shown.nodes.length ? <Num pv={billedLess(result, shown) ? shown.costAlways : shown.monthlyCost} /> : "–"}</span>
        </span>
        <span className="flex flex-col leading-tight" title="The average time a request takes on the slowest route through the design">
          <span className="whitespace-nowrap text-[11px] text-slate-600">Slowest route</span>
          <span className={`whitespace-nowrap text-[15px] font-semibold tabular-nums ${misses("latency") ? "text-rose-700" : "text-slate-900"}`}>{shown.nodes.length ? <Num pv={shown.latency.mean} /> : "–"}</span>
        </span>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
        <div className="flex items-center">
          <button className="rounded-xl p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 disabled:hover:bg-transparent" onClick={undo} disabled={!history.past} title="Undo (Ctrl+Z)" aria-label="Undo">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
          </button>
          <button className={`${history.future ? "" : "hidden sm:block"} rounded-xl p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 disabled:opacity-30 disabled:hover:bg-transparent`} onClick={redo} disabled={!history.future} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m15 14 5-5-5-5" /><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></svg>
          </button>
        </div>
        <SaveButton />
        <Button size="sm" variant="ghost" onClick={share} title="Copy a link that opens this design">Share</Button>
        <DownloadMenu onPng={exportPng} onJson={exportJson} />
        {!panelOpen && (
          <button className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900" onClick={() => setState({ panelOpen: true })} title="Show the side panel">
            <Icon name="panel" size={16} /><span className="hidden sm:inline">Panel</span>
          </button>
        )}
      </div>
    </div>
  );
}
