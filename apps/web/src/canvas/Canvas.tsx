import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  ReactFlow, Background, Controls, ControlButton, MiniMap, Panel, MarkerType, useReactFlow, getViewportForBounds,
  type Connection, type EdgeChangeset, type NodeChangeset, type Edge, type IsValidConnection, type ReactFlowInstance,
} from "@xyflow/react";
import type { ArchNode } from "@systemcraft/shared";
import { REGISTRY, STANDARD, getType } from "@systemcraft/knowledge";
import { edgeId, layOut } from "@systemcraft/engine";
import { ScEdge, ScNode, type ScEdgeType, type ScNodeType } from "./ScNode";
import { Icon, RoleIcon } from "../components/Icon";
import { addEdge, addNode, applyDesign, autoPosition, getState, go, removeElements, select, setState, toast, updateArch, useStore } from "../store";
import { billedLess, costAgainst, HEALTH_STYLE, healthStyle, limitReasons, markedPath, tierLabel, unusedParts, signed } from "../format";
import { GLASS } from "../components/kit";
import { panelSpace, usePanelSpace, useWindowWidth } from "../panelSpace";
import { StressButton, StressTest } from "./StressTest";

const nodeTypes = { sc: ScNode };
const edgeTypes = { sc: ScEdge };
const DND_TYPE = "application/x-systemcraft-type";

const GROUPS: { title: string; roles: string[] }[] = [
  { title: "Entry", roles: ["entry", "gateway", "realtime"] },
  { title: "Compute", roles: ["compute", "consumer"] },
  { title: "Data", roles: ["datastore", "cache"] },
  { title: "Messaging", roles: ["queue"] },
  { title: "Security", roles: ["security"] },
  { title: "AI and other services", roles: ["external"] },
];

function PaletteItem({ t, onPick }: { t: (typeof REGISTRY)[number]; onPick: () => void }) {
  return (
    <button
      draggable
      onDragStart={(e) => { e.dataTransfer.setData(DND_TYPE, t.id); e.dataTransfer.effectAllowed = "move"; }}
      onClick={() => { addNode(t.id); onPick(); }}
      className="flex min-h-11 w-full cursor-grab items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 active:cursor-grabbing"
      title={`${t.label}: for example ${t.example}`}
    >
      <RoleIcon role={t.role} size={28} />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium text-slate-900">{t.label}</span>
        <span className="block truncate text-[11px] text-slate-600">{t.example}</span>
      </span>
    </button>
  );
}

/** "Add component": a floating button on the canvas that opens the palette, grouped by what the component does. */
function AddMenu() {
  const open = useStore((s) => s.paletteOpen);
  const setOpen = (v: boolean) => setState({ paletteOpen: v });
  const rf = useReactFlow<ScNodeType, ScEdgeType>(), was = useRef(false);
  // the list covers the left of the canvas: move a design that lies under it into what is left
  useEffect(() => {
    if (window.innerWidth < 640) return;
    if (!open) { if (was.current) setState((s) => ({ fitNonce: s.fitNonce + 1 })); was.current = false; return; } // the room it took is free again
    was.current = true;
    const t = setTimeout(() => {
      const box = document.querySelector("[data-palette]")?.getBoundingClientRect(), z = rf.getZoom();
      if (box && rf.getNodes().some((n) => { const p = rf.flowToScreenPosition(n.position); return p.x < box.right && p.x + 206 * z > box.left && p.y + 100 * z > box.top && p.y < box.bottom; })) fitFree(rf);
    }, 60);
    return () => clearTimeout(t);
  }, [open, rf]);
  const [extras, setExtras] = useState(false);
  const viewing = useStore((s) => !!s.overlay && !s.overlay.editable);
  useEffect(() => { if (viewing) setOpen(false); }, [viewing]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  const [find, setFind] = useState("");
  const q = find.trim().toLowerCase();
  // a search looks through every type, shown or not
  const types = REGISTRY.filter((t) => (q ? `${t.label} ${t.example} ${t.id}`.toLowerCase().includes(q) : t.core || extras));
  return (
    <Panel position="top-left" style={{ marginTop: "calc(var(--sc-header-h, 56px) + 20px)", zIndex: open ? 20 : undefined }}>
      <div className="flex gap-2">
      <button
        data-tour="add"
        disabled={viewing}
        title={viewing ? "You are looking at another version. Go back to your design to add a component." : undefined}
        className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-40"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <Icon name={open ? "close" : "plus"} size={16} /> {open ? "Close" : "Add component"}
      </button>
      {!open && <StressButton />}
      </div>
      {open && (
        <div data-palette className={`sc-pop sc-scroll sc-more mt-2 max-h-[calc(100dvh-var(--sc-top,0px)-var(--sc-header-h,56px)-230px)] w-[min(320px,calc(100vw-2rem))] overflow-y-auto rounded-2xl p-2 ${GLASS}`}>
          <div className="px-2 pb-2 pt-1 text-xs text-slate-600">Click each component you need. Then drag from the right edge of one to another to connect them.</div>
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find one, such as Kafka or CDN" aria-label="Find a component"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-200/60" />
          <label className="mt-1 flex items-center gap-2 px-2 py-1.5 text-xs text-slate-600">
            <input type="checkbox" className="accent-slate-900" checked={extras} onChange={(e) => setExtras(e.target.checked)} />
            Show all {REGISTRY.length} types, such as CDN, firewall and AI model
          </label>
          {types.length === 0 && <div className="px-2 py-3 text-xs text-slate-600">No component matches “{find}”.</div>}
          {GROUPS.map((g) => {
            const items = types.filter((t) => g.roles.includes(t.role));
            if (!items.length) return null;
            return (
              <div key={g.title} className="mb-1">
                <div className="px-2 pb-0.5 pt-2 text-xs font-semibold text-slate-900">{g.title}</div>
                <div className="grid grid-cols-1">{items.map((t) => <PaletteItem key={t.id} t={t} onPick={() => { if (window.innerWidth < 640) setOpen(false); }} />)}</div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

const LINE = { other: <svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="#94a3b8" strokeWidth="2" /></svg>, route: <svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="#7c3aed" strokeWidth="3" /></svg>, later: <svg width="22" height="6" aria-hidden><line x1="0" y1="3" x2="22" y2="3" stroke="#0891b2" strokeWidth="2" strokeDasharray="5 3" /></svg> };

/** The key to the canvas, always in view: what the bar's colours and the line styles mean. Only what is on screen is listed. */
function Legend({ overloaded, later, catchingUp, unused, map }: { /** the small map is shown in the other corner */ map: boolean; overloaded: boolean; later: boolean; catchingUp: boolean; unused: boolean }) {
  const stress = useStore((s) => s.stress !== null);
  if (stress) return null;
  return (
    <Panel position="bottom-left" style={{ marginLeft: 58, maxWidth: `calc(100vw - ${map ? 320 : 88}px - var(--sc-panel-w, 0px))` }}>
      <div data-tour="key" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
        <span className="font-medium text-slate-800">Utilization:</span>
        {([ "healthy", "warning", "critical", ...(catchingUp ? ["saturated_draining" as const] : [])] as const).map((h) => (
          <span key={h} className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: HEALTH_STYLE[h].hex }} />{HEALTH_STYLE[h].label}{h === "healthy" ? ` (under ${STANDARD.healthyBelowPct}%)` : h === "critical" ? ` (over ${STANDARD.criticalAbovePct}%)` : h === "warning" ? ` (${STANDARD.healthyBelowPct}–${STANDARD.criticalAbovePct}%)` : ""}</span>
        ))}
        {unused && <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-slate-400" />No traffic</span>}
        <span className="inline-flex items-center gap-1.5">{LINE.route}{overloaded ? "Overloaded route" : "Slowest route"}</span>
        <span className="inline-flex items-center gap-1.5">{LINE.other}Other calls</span>
        {later && <span className="inline-flex items-center gap-1.5">{LINE.later}Done later, from a queue</span>}
      </div>
    </Panel>
  );
}

/** Fit the design into the part of the canvas the header, the open panel, the key and the minimap leave free, never enlarging it. */
function fitOptions(panelOpen: boolean, nodes = getState().arch.nodes.length, stress = getState().stress !== null) {
  // the stress card grows with what it has to say, and the open palette covers the left side
  const card = stress && typeof document !== "undefined" ? document.querySelector<HTMLElement>("[data-tour=stress-card]")?.offsetHeight ?? 340 : 0;
  const palette = typeof document !== "undefined" && !!document.querySelector("[data-palette]");
  // on a phone the panel covers the lower half instead of the right side
  if (typeof window !== "undefined" && window.innerWidth < 640) return { padding: { top: stress ? "240px" : "190px", left: "14px", right: "14px", bottom: stress ? `${Math.min(card, window.innerHeight * 0.46) + 24}px` as `${number}px` : panelOpen ? "58%" : "110px" }, maxZoom: 1 } as const;
  return { padding: { top: "132px", left: palette ? "360px" : "48px", bottom: stress ? `${card + 34}px` as `${number}px` : nodes > 8 ? "264px" : "96px", right: `${Math.max(48, panelSpace(getState(), window.innerWidth) + 28)}px` }, maxZoom: 1 } as const;
}

const MIN_ZOOM = 0.1;
/** Fits the design and centres it in that free part. (React Flow centres on the whole window and only then moves clear of the paddings.) */
function fitFree(rf: Pick<ReactFlowInstance<ScNodeType, ScEdgeType>, "getNodes" | "getNodesBounds" | "setViewport">, duration = 200) {
  const nodes = rf.getNodes(), box = document.querySelector(".react-flow")?.getBoundingClientRect();
  if (!nodes.length || !box) return;
  const { padding: p, maxZoom } = fitOptions(getState().panelOpen);
  const panel = getState().panelOpen && window.innerWidth >= 640 ? document.querySelector<HTMLElement>("[data-tour=panel]")?.offsetWidth : undefined;
  const px = (v: string, of: number) => (v.endsWith("%") ? (parseFloat(v) / 100) * of : parseFloat(v));
  const left = px(p.left, box.width), top = px(p.top, box.height);
  const v = getViewportForBounds(rf.getNodesBounds(nodes), Math.max(80, box.width - left - (panel ? panel + 28 : px(p.right, box.width))), Math.max(80, box.height - top - px(p.bottom, box.height)), MIN_ZOOM, maxZoom, 0);
  void rf.setViewport({ x: v.x + left, y: v.y + top, zoom: v.zoom }, { duration });
}

/** Zoomed out too far to read a card, the part to look at carries a label of a readable size (index.css, .sc-far). */
const FAR_ZOOM = 0.5;
function far(zoom: number) {
  const el = document.getElementById("sc-canvas");
  if (!el) return;
  el.toggleAttribute("data-far", zoom < FAR_ZOOM);
  if (zoom < FAR_ZOOM) el.style.setProperty("--sc-unzoom", String(1 / zoom));
}

export function Canvas() {
  const arch = useStore((s) => s.arch);
  const result = useStore((s) => s.result);
  const panelOpen = useStore((s) => s.panelOpen);
  const overlay = useStore((s) => s.overlay);
  const selection = useStore((s) => s.selection);
  const fitNonce = useStore((s) => s.fitNonce);
  const stressOpen = useStore((s) => s.stress !== null);
  const phonePanel = panelOpen && typeof window !== "undefined" && window.innerWidth < 640;
  const rf = useReactFlow<ScNodeType, ScEdgeType>();
  const shown = overlay?.result ?? result;
  // a scenario overlay may carry its own design (e.g. an inserted queue); otherwise draw the current design
  const view = overlay?.arch ?? arch;
  const nodesForView = view.nodes;

  // React Flow keeps measured sizes on its node objects, so nodes live in local state and are re-synced from the design.
  const [nodes, setNodes] = useState<ScNodeType[]>([]);
  useEffect(() => {
    const crit = new Set(markedPath(shown).ids);
    const spof = new Set(shown.reliability.spofNodeIds);
    const lim = limitReasons(shown, !!(overlay?.arch ?? arch).constraints.requireN1);
    const worst = Math.max(0, ...shown.nodes.map((n) => (n.health === "critical" ? n.utilisation?.value ?? 0 : 0)));
    const tied = new Set(shown.nodes.filter((n) => worst > 0 && n.health === "critical" && worst - (n.utilisation?.value ?? 0) < 0.05).map((n) => n.nodeId));
    const wrong = new Set(shown.issues.filter((i) => i.severity === "error").map((i) => i.nodeId));
    // on a scenario, the parts that differ from the design say what they were
    const mine = overlay?.arch && !overlay.editable ? new Map(arch.nodes.map((n) => [n.id, n])) : null;
    const was = (n: ArchNode): string | undefined => {
      const m = mine?.get(n.id);
      if (!mine) return undefined;
      if (!m) return "New";
      if (m.type !== n.type) return `Was ${getType(m.type)?.label ?? m.type}`;
      if (m.tier.instanceSize !== n.tier.instanceSize) return `Was ${tierLabel(m.tier.instanceSize).split(/ · |: | \(/)[0]}${m.tier.replicas > 1 ? `, ${m.tier.replicas} replicas` : ""}`;
      return m.tier.replicas !== n.tier.replicas ? `Was ${m.tier.replicas} cop${m.tier.replicas === 1 ? "y" : "ies"}` : undefined;
    };
    // the same billing as the total in the top bar
    const kept = billedLess(result, shown);
    const xs = nodesForView.map((n, i) => (n.position ?? autoPosition(i)).x), middle = (Math.min(...xs) + Math.max(...xs)) / 2;
    const resById = new Map(shown.nodes.map((r) => [r.nodeId, r]));
    setNodes((prev) => {
      const pm = new Map(prev.map((p) => [p.id, p]));
      return nodesForView.map((n, i): ScNodeType => {
        const p = pm.get(n.id);
        return {
          ...(p ?? {}),
          id: n.id,
          type: "sc",
          position: n.position ?? p?.position ?? autoPosition(i),
          data: { node: n, res: resById.get(n.id), critical: crit.has(n.id), spof: spof.has(n.id), limit: lim.get(n.id) ?? null, was: was(n), error: wrong.has(n.id), tied: tied.has(n.id), kept, onRight: (n.position ?? autoPosition(i)).x > middle },
          zIndex: lim.has(n.id) || tied.has(n.id) ? 1002 : 0, // its label is drawn over its neighbours, and over their connections' figures
          selected: selection?.kind === "node" && selection.id === n.id,
        };
      });
    });
  }, [nodesForView, shown, selection, overlay, arch, result]);

  const edges = useMemo<ScEdgeType[]>(() => {
    const resByKey = new Map(shown.edges.map((r) => [r.key, r]));
    const path = markedPath(shown).ids;
    const critPairs = new Set(path.slice(1).map((to, i) => `${path[i]}->${to}`));
    const typeOf = new Map(view.nodes.map((n) => [n.id, n.type]));
    // a figure half-way along a line that passes behind another card would cover that card: it goes just below it
    const at = new Map(view.nodes.map((n, i) => [n.id, n.position ?? autoPosition(i)]));
    const below = (from: string, to: string): number | undefined => {
      const a = at.get(from), b = at.get(to);
      if (!a || !b) return undefined;
      const x = (a.x + 206 + b.x) / 2, y = (a.y + b.y) / 2 + 48;
      for (const [id, p] of at) if (id !== from && id !== to && x > p.x - 20 && x < p.x + 226 && y > p.y - 4 && y < p.y + 108) return p.y + 112 - y;
      return Math.abs(b.x - a.x - 206) < 110 && Math.abs(b.y - a.y) < 60 ? 16 : undefined; // a short line would vanish behind its own figure
    };
    return view.edges.map((e) => {
      const key = edgeId(e);
      const async = e.mode === "async" && getType(typeOf.get(e.from) ?? "")?.trait === "buffer";
      const critical = critPairs.has(`${e.from}->${e.to}`) && !async;
      return {
        id: key,
        source: e.from,
        target: e.to,
        type: "sc",
        selected: selection?.kind === "edge" && selection.key === key,
        markerEnd: { type: MarkerType.ArrowClosed, color: async ? "#0891b2" : critical ? "#7c3aed" : "#94a3b8", width: 13, height: 13, markerUnits: "userSpaceOnUse" },
        data: { edge: e, res: resByKey.get(key), critical, later: async, below: below(e.from, e.to) },
      };
    });
  }, [view.edges, view.nodes, shown, selection]);

  const onNodesChange = useCallback((changes: NodeChangeset<ScNodeType>) => {
    setNodes((ns) => changes.applyTo(ns));
    const cur = getState().selection;
    for (const c of changes.toArray()) {
      if (c.type !== "select") continue;
      if (c.selected) select({ kind: "node", id: c.id });
      else if (cur?.kind === "node" && cur.id === c.id && getState().selection === cur) select(null);
    }
  }, []);

  const onEdgesChange = useCallback((changes: EdgeChangeset<ScEdgeType>) => {
    const cur = getState().selection;
    for (const c of changes.toArray()) {
      if (c.type !== "select") continue;
      if (c.selected) select({ kind: "edge", key: c.id });
      else if (cur?.kind === "edge" && cur.key === c.id && getState().selection === cur) select(null);
    }
  }, []);

  const onNodeDragStop = useCallback((_e: unknown, _n: ScNodeType, dragged: ScNodeType[]) => {
    const pos = new Map(dragged.map((d) => [d.id, { x: Math.round(d.position.x), y: Math.round(d.position.y) }]));
    updateArch((a) => { for (const n of a.nodes) { const p = pos.get(n.id); if (p) n.position = p; } });
  }, []);

  /** a scenario design on the canvas is not the current design: editing it would change nodes that do not exist */
  const readOnly = !!overlay?.arch && !overlay.editable;
  // the canvas stays loaded behind the other pages, where a key press is not meant for it
  const away = useStore((s) => s.page !== "editor");
  const onConnect = useCallback((c: Connection) => { if (c.source && c.target && !readOnly) addEdge(c.source, c.target); }, [readOnly]);

  const isValidConnection = useCallback<IsValidConnection<ScEdgeType>>((c: ScEdgeType | Connection | Edge) => {
    const a = getState().arch;
    return c.source !== c.target && !a.edges.some((e) => e.from === c.source && e.to === c.target);
  }, []);

  const onDelete = useCallback(({ nodes: ns, edges: es }: { nodes: ScNodeType[]; edges: ScEdgeType[] }) => {
    if (readOnly) return;
    removeElements(ns.map((n) => n.id), es.map((e) => e.id));
  }, [readOnly]);

  /** Puts every part in a column by its step in the request, as a new draft is drawn. */
  const tidy = useCallback(() => {
    updateArch((a) => { layOut(a.nodes, a.edges); });
    setState((s) => ({ fitNonce: s.fitNonce + 1 }));
    toast("Components arranged. Press Ctrl+Z to undo.");
  }, []);

  const onDragOver = useCallback((e: DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }, []);
  const onDrop = useCallback((e: DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData(DND_TYPE);
    if (!type) return;
    if (readOnly) { toast("This is a scenario view. Press “Back to design” to edit."); return; }
    const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(type, { x: Math.round(p.x - 100), y: Math.round(p.y - 40) });
  }, [rf, readOnly]);

  useEffect(() => {
    const t = setTimeout(() => { fitFree(rf); }, 60);
    return () => clearTimeout(t);
  }, [fitNonce, stressOpen, phonePanel, rf]); // opening the stress card covers the lower part of the canvas, so the design moves clear of it

  // the panel opened or grew over a part of the design, or another design was put on the canvas: fit again, but leave a view that is still clear of it alone
  const panelWide = useStore((s) => s.panelWide);
  useEffect(() => {
    if (!panelOpen || window.innerWidth < 640) return;
    const t = setTimeout(() => {
      const edge = document.querySelector("[data-tour=panel]")?.getBoundingClientRect().left ?? Infinity, z = rf.getZoom();
      if (rf.getNodes().some((n) => { const p = rf.flowToScreenPosition(n.position); return p.x < window.innerWidth && p.x + 206 * z > edge + 8; })) fitFree(rf);
    }, 320);
    return () => clearTimeout(t);
  }, [panelOpen, panelWide, overlay?.arch, rf]);

  // the wide panel squeezed the design into what it left: take the room back when it narrows or closes
  const hadWide = useRef(false);
  useEffect(() => {
    const wide = panelSpace(getState(), window.innerWidth) > 500;
    if (hadWide.current && !wide) setTimeout(() => fitFree(rf), 320);
    hadWide.current = wide;
  });

  // a part named in a panel: go to it when it is out of view, or too small to read
  const focus = useStore((s) => s.focus);
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => {
      const n = rf.getNode(focus.id);
      if (!n) return;
      const z = rf.getZoom(), p = rf.flowToScreenPosition(n.position), panel = panelSpace(getState(), window.innerWidth);
      if (z >= 0.7 && p.x > 10 && p.x + 206 * z < window.innerWidth - panel && p.y > 90 && p.y + 100 * z < window.innerHeight - 70) return;
      const zoom = Math.max(z, 0.9);
      void rf.setCenter(n.position.x + 103 + panel / 2 / zoom, n.position.y + 50, { zoom, duration: 300 });
    }, 60);
    return () => clearTimeout(t);
  }, [focus, rf]);

  // Escape leaves a preview, unless something above it is open or a field is being edited. The stress test closes itself.
  useEffect(() => {
    if (!readOnly) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || getState().stress !== null || document.querySelector("[role=dialog]") || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement | null)?.tagName ?? "")) return;
      setState({ overlay: null });
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [readOnly]);

  // the preview bar sits between the buttons on the left and the panel, or under those buttons when that is too narrow
  const space = usePanelSpace(), free = useWindowWidth() - space;
  const beside = free >= 760, buttons = 302;
  const previewPlace = free < 560 && !space ? { marginTop: "calc(var(--sc-header-h, 56px) + 20px)" } : {
    marginTop: `calc(var(--sc-header-h, 56px) + ${beside ? 20 : 70}px)`, left: beside && space ? (free + buttons) / 2 : free / 2, maxWidth: beside && space ? free - buttons - 46 : free - 32,
  };

  const changed = readOnly && nodes.some((n) => n.data.was);
  // what the previewed design costs against the one it would replace
  const diff = changed && result.monthlyCost.value !== null && overlay?.result.monthlyCost.value != null ? costAgainst(result, overlay.result).value : null;
  return (
    <div id="sc-canvas" className="relative h-full w-full" onDragOver={onDragOver} onDrop={onDrop}>
      <ReactFlow<ScNodeType, ScEdgeType>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={onNodeDragStop}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onDelete={onDelete}
        onPaneClick={() => select(null)}
        deleteKeyCode={readOnly || away ? null : ["Backspace", "Delete"]}
        onMove={(_e, v) => far(v.zoom)}
        onInit={(i) => far(i.getZoom())}
        fitView
        fitViewOptions={fitOptions(panelOpen)}
        minZoom={MIN_ZOOM}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={24} size={1.2} color="#d5dbe6" />
        <Controls showInteractive={false} position="bottom-left" fitViewOptions={fitOptions(panelOpen)} onFitView={() => fitFree(rf)}>
          {!readOnly && nodes.length > 1 && <ControlButton onClick={tidy} title="Auto-arrange: line up the components from left to right" aria-label="Auto-arrange"><Icon name="tidy" size={13} className="!fill-none" /></ControlButton>}
        </Controls>
        {nodes.length > 8 && !stressOpen && <MiniMap pannable zoomable position="bottom-right" className="!rounded-xl !border !border-slate-200 !shadow-md" style={{ marginRight: space + 12, marginBottom: 58 }} nodeColor={(n) => {
          const r = (n.data as { res?: { health: string; totalRps: { value: number | null } } }).res;
          return r?.totalRps.value === 0 ? "#cbd5e1" : healthStyle(r?.health).hex;
        }} />}
        {overlay && (
          <Panel position="top-center" className="w-max max-w-[calc(100vw-2rem)] max-sm:!mt-[calc(var(--sc-header-h,56px)+68px)]" style={previewPlace} /* between the buttons on the left and the panel */>
            <div className="sc-pop flex items-center gap-3 rounded-full border border-violet-200 bg-violet-50 px-4 py-1.5 text-sm text-violet-900 shadow-[0_8px_30px_-8px_rgba(91,33,182,0.35)]">
              <span className="min-w-0 truncate">Showing <b>{overlay.label}</b>{diff !== null ? `: ${Math.abs(diff) < 0.005 ? "the same cost" : signed(diff, "usd_per_month")}` : ""}{readOnly ? " (read-only)" : ""}</span>
              <button className="shrink-0 rounded-full border border-violet-300 bg-white px-2.5 py-0.5 text-xs font-medium hover:bg-violet-100" onClick={() => setState({ overlay: null, stress: null })}>Back to design</button>
              {changed && <button className="shrink-0 rounded-full bg-violet-700 px-2.5 py-0.5 text-xs font-medium text-white hover:bg-violet-800" onClick={() => { applyDesign(overlay.arch!); toast("Applied. Ctrl+Z undoes it."); }}>Use this design</button>}
            </div>
          </Panel>
        )}
        {arch.nodes.length === 0 && (
          <Panel position="top-center">
            <div className={`sc-rise mt-28 max-w-sm rounded-2xl px-5 py-4 text-center text-sm text-slate-600 ${GLASS}`}>
              <div className="mb-1 font-semibold text-slate-900">An empty design</div>
              Pick components with <b>Add component</b> at the top left, then drag from the right edge of one component to another to connect them.
              <div className="mt-3"><button className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800" onClick={() => go("new")}>Or describe it in words</button></div>
            </div>
          </Panel>
        )}
        <AddMenu />
        {nodes.length > 0 && <Legend map={nodes.length > 8} overloaded={markedPath(shown).overloaded} later={edges.some((e) => e.data?.later)} catchingUp={shown.nodes.some((n) => n.health === "saturated_draining")} unused={unusedParts(shown).length > 0} />}
        <StressTest />
      </ReactFlow>
    </div>
  );
}
