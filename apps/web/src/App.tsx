import { TOOL } from "./names";
import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { api, errorText } from "./api";
import { downloadBackup, getState, OPEN_DESIGN_KEYS, redo, select, selected, setState, undo, useStore } from "./store";
import { Button } from "./components/ui";
import { usePanelSpace } from "./panelSpace";
import { Canvas } from "./canvas/Canvas";
import { Toolbar } from "./panels/Toolbar";
import { Inspector } from "./panels/Inspector";
import { ResultsPanel } from "./panels/Results";
import { ReportBody, ReportPage } from "./panels/ReportPage";
import { AiRunDrawer } from "./panels/ai/Grounding";
import { ScenariosPanel } from "./panels/Scenarios";
import { AdvisePanel } from "./panels/Advise";
import { ComparePage } from "./panels/Comparison";
import { MyDesignsPage } from "./panels/MyDesigns";
import { NewDesignPage } from "./panels/NewDesign";
import { HelpPage } from "./panels/HelpPage";
import { Header } from "./components/Header";
import { pageMoved } from "./components/PageFrame";
import { PAGES, type Page } from "./pages";
import { AiPanel } from "./panels/ai/AiPanel";
import { WhyModal } from "./components/Num";
import { ProveItPanel } from "./panels/ProveIt";
import { AccountWindow, SavedDesigns, TeamWindow } from "./panels/Account";
import { AiSettings } from "./panels/AiSettings";
import { watchKey } from "./aiKey";
import { CalibrateWindow, ImportNotes } from "./panels/Import";
import { Tour } from "./components/Tour";
import { Welcome } from "./components/Welcome";
import { GLASS, Segmented } from "./components/kit";
import { Icon } from "./components/Icon";

function useHealthCheck() {
  useEffect(() => {
    let cancelled = false;
    let missed = 0, soon: ReturnType<typeof setTimeout> | undefined;
    const check = () =>
      api.health()
        .then((health) => { missed = 0; if (!cancelled) setState({ server: { status: "online", health } }); })
        .catch((e) => {
          if (cancelled) return;
          // one missed call is often the network settling: ask again shortly before calling the server unreachable
          if (++missed > 1) setState({ server: { status: "offline", error: errorText(e) } });
          clearTimeout(soon);
          soon = setTimeout(check, missed > 1 ? 10_000 : 1_500);
        });
    void check();
    const t = setInterval(check, 60_000);
    return () => { cancelled = true; clearInterval(t); clearTimeout(soon); };
  }, []);
}

function Toast() {
  const t = useStore((s) => s.toast);
  const low = useStore((s) => s.stress === null || s.page !== "editor"), banner = useStore((s) => !!s.overlay);
  // a message that asks nothing leaves at the next press, so that it never covers what someone is working on
  useEffect(() => {
    if (!t || t.actions || t.tone === "error") return;
    const close = () => { if (getState().toast === t) setState({ toast: null }); }, soon = setTimeout(() => window.addEventListener("pointerdown", close, { once: true }), 900);
    return () => { clearTimeout(soon); window.removeEventListener("pointerdown", close); };
  }, [t]);
  if (!t) return null;
  return (
    <div role="status" aria-live="polite" className={`fixed left-[calc((100vw-var(--sc-panel-w,0px))/2)] z-[45] ${low ? `bottom-20 max-sm:bottom-auto ${banner ? "max-sm:top-[calc(var(--sc-top,0px)+var(--sc-header-h,56px)+124px)]" : "max-sm:top-[calc(var(--sc-top,0px)+var(--sc-header-h,56px)+72px)]"}` : "top-[calc(var(--sc-top,0px)+var(--sc-header-h,56px)+72px)]"} w-max max-w-[min(32rem,calc(100vw-var(--sc-panel-w,0px)-2rem))] -translate-x-1/2 rounded-2xl px-4 py-2 text-sm shadow-xl print:hidden ${t.tone === "error" ? "bg-rose-600/90 text-white" : "bg-slate-900/75 text-white"} sc-rise`}>
      {t.text}{t.actions?.map((a) => <button key={a.label} className="ml-2.5 rounded-lg bg-white/15 px-2 py-0.5 text-left font-medium underline-offset-2 hover:bg-white/25" onClick={a.run}>{a.label}</button>)}
    </div>
  );
}

/** A message from whoever runs the site (SITE_NOTICE), until this browser closes it. A changed message shows again. */
function SiteNotice() {
  const notice = useStore((s) => (s.server.status === "online" ? s.server.health.notice : undefined));
  const [closed, setClosed] = useState(() => { try { return localStorage.getItem("systemcraft.notice"); } catch { return null; } });
  if (!notice || notice === closed) return null;
  const close = () => { setClosed(notice); try { localStorage.setItem("systemcraft.notice", notice); } catch { /* shown again next time */ } };
  return (
    <div role="region" aria-label="Notice" className="flex items-start gap-3 bg-amber-100 px-4 py-2 text-sm text-amber-950 print:hidden">
      <p className="min-w-0 flex-1 break-words">{notice.split(/(https:\/\/[^\s<>"]*[^\s<>".,;:!?)])/).map((t, i) => (i % 2 ? <a key={i} href={t} className="font-medium underline">{t}</a> : t))}</p>
      <button className="-my-1 rounded-lg p-1.5 hover:bg-amber-200" onClick={close} aria-label="Close the notice"><Icon name="close" size={14} /></button>
    </div>
  );
}

type PanelTab = "summary" | "whatif" | "improve" | "ask";
const TABS: { value: PanelTab; label: string }[] = [
  { value: "summary", label: "Summary" }, { value: "whatif", label: "Scenarios" }, { value: "improve", label: "Optimize" }, { value: "ask", label: "AI Advisor" },
];

/** The page open in the panel: its tab, the tool inside it (null on the tab's opening page), and the way back. */
function usePage(): { tab: PanelTab; tool: string | null; back: () => void } {
  const s = { tab: useStore((x) => x.tab), whatIf: useStore((x) => x.whatIf), improve: useStore((x) => x.improve), aiTab: useStore((x) => x.aiTab) };
  const back = { whatif: () => setState({ tab: "scenarios", whatIf: "home" }), improve: () => setState({ tab: "advise", improve: "home" }), ask: () => setState({ tab: "ai", aiTab: "advisor" }) };
  if (s.tab === "scenarios") return { tab: "whatif", tool: s.whatIf === "home" ? null : s.whatIf, back: back.whatif };
  if (s.tab === "advise") return { tab: "improve", tool: s.improve === "home" ? null : s.improve, back: back.improve };
  if (s.tab === "ai") return s.aiTab === "architect" ? { tab: "improve", tool: "architect", back: back.improve } : { tab: "ask", tool: s.aiTab === "advisor" ? null : s.aiTab, back: back.ask };
  return { tab: "summary", tool: null, back: () => select(null) };
}

function SidePanel() {
  const tab = useStore((s) => s.tab), opening = useStore((s) => s.opening); // a tool starts afresh with another design
  const selection = useStore((s) => selected(s.arch, s.selection));
  const wide = useStore((s) => s.panelWide);
  const setWide = (f: (w: boolean) => boolean) => setState((s) => ({ panelWide: f(s.panelWide) }));
  const [aiMounted, setAiMounted] = useState(tab === "ai");
  useEffect(() => { if (tab === "ai") setAiMounted(true); }, [tab]);
  const page = usePage();
  const showInspector = page.tab === "summary" && !!selection;
  // a tab opens on its own front page: the list of what it can do, or the answers for AI Advisor
  const go = (t: PanelTab) => {
    if (t === "summary") setState({ selection: null, tab: "results" });
    else if (t === "whatif") setState({ tab: "scenarios", whatIf: "home" });
    else if (t === "improve") setState({ tab: "advise", improve: "home" });
    else setState({ tab: "ai", aiTab: "advisor" });
  };
  return (
    <aside data-tour="panel" className={`sc-slide absolute bottom-3 right-3 top-[calc(var(--sc-header-h,56px)+20px)] z-30 flex max-sm:top-[max(45vh,calc(var(--sc-header-h,56px)+20px))] flex-col overflow-hidden rounded-2xl print:hidden ${GLASS} ${wide && page.tool ? "lg:w-[min(720px,calc(100vw-1.5rem))] max-lg:w-[min(380px,calc(100vw-1.5rem))]" : "w-[min(380px,calc(100vw-1.5rem))]"}`}>
      <div className="flex items-center gap-1 px-3 pb-2.5 pt-3">
        <Segmented<PanelTab> value={page.tab} onChange={go} options={TABS} className="mr-auto" />
        <button className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-700" onClick={() => setState({ panelOpen: false })} aria-label="Hide the panel" title="Hide the panel"><Icon name="close" size={15} /></button>
      </div>
      {(showInspector || page.tool) && (
        <div className="flex items-center gap-2 px-3 pb-2">
          <button className="flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50" onClick={page.back}>
            <Icon name="back" size={13} /> {TABS.find((t) => t.value === page.tab)!.label}
          </button>
          {page.tool && <h2 className="truncate text-[13px] font-semibold text-slate-900">{TOOL[page.tool as keyof typeof TOOL]}</h2>}
          {page.tool && <button className="ml-auto hidden rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-700 lg:block" onClick={() => setWide((w) => !w)} title={wide ? "Narrow the panel" : "Widen the panel"} aria-label={wide ? "Narrow the panel" : "Widen the panel"}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{wide ? <path d="M14 4v16M4 12h6m0 0-3-3m3 3-3 3M20 12h-2" /> : <path d="M10 4v16M14 12h6m0 0-3-3m3 3-3 3M4 12h2" />}</svg>
        </button>}
        </div>
      )}
      <div className="border-t border-slate-200" />
      <div className={`sc-scroll min-h-0 flex-1 overflow-y-auto ${tab === "ai" ? "hidden" : ""}`}>
        {showInspector && <Inspector />}
        {page.tab === "summary" && !showInspector && <ResultsPanel />}
        {tab === "scenarios" && <ScenariosPanel key={opening} />}
        {tab === "advise" && <AdvisePanel key={opening} />}
      </div>
      {aiMounted && <div className={`min-h-0 flex-1 ${tab === "ai" ? "flex flex-col" : "hidden"}`}><AiPanel /></div>}
    </aside>
  );
}

/** When the page breaks, the designs come first: they can be downloaded before anything is reset. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const server = getState().server, health = server.status === "online" ? server.health : null;
    // the version and the error only: never the design or the key
    const details = `SystemCraft ${health?.version ?? "(version unknown)"}\n${error.name}: ${error.message}\n${(error.stack ?? "").split("\n").slice(1, 6).join("\n")}\n${navigator.userAgent}`;
    const startAgain = () => { try { for (const k of OPEN_DESIGN_KEYS) localStorage.removeItem(k); } catch { /* nothing was kept */ } window.location.assign("/"); };
    return (
      <main className="flex min-h-full items-center justify-center bg-slate-50 p-6">
        <div role="alert" className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">Something went wrong on this page</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-700">Your designs are still in this browser. Reload the page first. If it fails again, download a copy of your designs, then start with an example. Your designs stay under My designs.</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => window.location.reload()}>Reload</Button>
            <Button onClick={downloadBackup}>Download all designs</Button>
            <Button onClick={() => { downloadBackup(); setTimeout(startAgain, 800); }}>Download, then start with an example</Button>
          </div>
          <details className="mt-5 text-xs text-slate-600">
            <summary className="min-h-6 cursor-pointer font-medium">Details for a problem report</summary>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-3">{details}</pre>
            <p className="mt-2">These details do not include your design or your key.{health?.reportUrl && <> <a className="font-medium text-indigo-700 underline" href={health.reportUrl} target="_blank" rel="noopener">Report a problem</a></>}</p>
          </details>
        </div>
      </main>
    );
  }
}

/** Ctrl/Cmd+Z undoes a design edit, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes it; typing in a field keeps its own undo. */
function useUndoKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || getState().page !== "editor") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

const OTHER: Record<Exclude<Page, "editor">, () => ReactNode> = {
  designs: () => <MyDesignsPage />, new: () => <NewDesignPage />, compare: () => <ComparePage />, report: () => <ReportPage />, help: () => <HelpPage />,
};

export function App() {
  useHealthCheck();
  useUndoKeys();
  useEffect(watchKey, []);
  const page = useStore((s) => s.page), opening = useStore((s) => s.opening), panelOpen = useStore((s) => s.panelOpen), name = useStore((s) => s.arch.name);
  const space = usePanelSpace();
  useLayoutEffect(() => { document.documentElement.style.setProperty("--sc-panel-w", `${page === "editor" ? space : 0}px`); }, [space, page]);
  useEffect(() => { document.title = page === "editor" ? `${name || "Untitled design"} · SystemCraft` : `${PAGES[page].title} · SystemCraft`; }, [page, name]);
  const first = useRef(page);
  if (first.current !== page) pageMoved();
  // what is fixed to the window needs to know where the page starts, below the menu and a notice
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const set = () => document.documentElement.style.setProperty("--sc-top", `${el.offsetTop}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const editor = page === "editor";
  return (
    <ErrorBoundary>
      <ReactFlowProvider>
        <div className="relative flex h-dvh w-screen flex-col print:block print:h-auto print:w-auto">
        <SiteNotice />
        <Header />
        <div ref={body} className="relative min-h-0 flex-1 overflow-hidden text-slate-900 print:overflow-visible">
          {/* the editor stays loaded behind the other pages, so that coming back to it is instant and nothing in it is lost */}
          <div className="absolute inset-0 print:hidden" inert={!editor}>
            <div className="sc-backdrop" aria-hidden />
            {panelOpen && <button className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-slate-900 focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-white" onClick={() => document.querySelector<HTMLElement>("[data-tour=panel] button")?.focus()}>Skip to the results</button>}
            <div className="absolute inset-x-3 top-3 z-40"><Toolbar /></div>
            <main className="absolute inset-0"><h1 className="sr-only">Editor</h1><Canvas /></main>
            {panelOpen && <SidePanel />}
          </div>
          {!editor && <div className="absolute inset-0 z-40 print:static">{OTHER[page]()}</div>}
        </div>
        </div>
        {editor && <div className="hidden print:block"><ReportBody img={null} /></div>}
        <ProveItPanel />
        <SavedDesigns />
        <TeamWindow />
        <AccountWindow />
        <AiSettings />
        <ImportNotes />
        <CalibrateWindow key={opening} />
        <Welcome />
        <Tour />
        <WhyModal />
        <AiRunDrawer />
        <Toast />
      </ReactFlowProvider>
    </ErrorBoundary>
  );
}
