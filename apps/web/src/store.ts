// Tiny external store (useSyncExternalStore) holding the design, the engine result and UI state.
// Every change to `arch` re-runs the deterministic engine in the browser, debounced to one animation frame.
import { useRef, useSyncExternalStore } from "react";

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}
import type { ImportNote } from "@systemcraft/integrations";
import type { MeResponse, ArchEdge, ArchNode, Architecture, EngineResult, HealthResponse, PValue, ReportResponse } from "@systemcraft/shared";
import { joinAround, runEngine, EXAMPLES, edgeId, freeSpot, confidence, type ConfidenceResult, type Observed, type RunOptions } from "@systemcraft/engine";
import { CAPACITY_MODEL_VERSION, BASE_PRICE_BOOK, getType, SCHEMA_VERSION, newerFormat, stamped } from "@systemcraft/knowledge";
import { safeLS, uuid } from "./session";
import type { Resilience, WorkerReply } from "./confidence.worker";
import { download, strayEntries } from "./format";
import { contentKey, DESIGN_KEY, designText, dropDesign, readDesigns, withDesign, type MyDesign } from "./library";
import { pageAt, PAGES, type Page } from "./pages";

export { sessionId } from "./session";

export type Selection = { kind: "node"; id: string } | { kind: "edge"; key: string } | null;
/** `team`: it came from a team's saved design, so it leaves this browser at sign-out */
export interface Snapshot { id: string; name: string; arch: Architecture; at: string; team?: boolean }
/** A scenario shown on the canvas. `arch` is the design it ran on; `editable` marks one with the same topology as the
 *  current design (the stress test), so edits still go to the current design. Others are read-only. */
export interface Overlay { label: string; result: EngineResult; arch?: Architecture; editable?: boolean }
export type RightTab = "inspect" | "results" | "scenarios" | "ai" | "advise";
/** The tool open in "Scenarios" and in "Optimize"; "home" is the list of tools. "scale" and "swap" are the two halves of
 *  "Change a component". */
export type WhatIfTool = "home" | "surge" | "scale" | "swap" | "failure";
export type ImproveTool = "home" | "budget" | "review";
export type AiTab = "advisor" | "architect" | "report";
/** The confidence estimate for the current design (computed in a worker after edits settle). */
export interface ConfidenceState { key: string; status: "pending" | "ready"; value: ConfidenceResult | null }
export type ServerState = { status: "checking" } | { status: "offline"; error: string } | { status: "online"; health: HealthResponse };

export interface AppState {
  page: Page;
  arch: Architecture;
  /** the design on the canvas in My designs; null for an example or a shared design that has not been changed */
  mine: string | null;
  /** counts the designs opened: what a tool found for one of them is not for the next */
  opening: number;
  designs: MyDesign[];
  /** designs in this browser that a newer version of the app made */
  unreadDesigns: number;
  result: EngineResult;
  /** when the profile is not standard, the same design under the standard profile */
  standardResult: EngineResult | null;
  selection: Selection;
  snapshots: Snapshot[];
  why: PValue | null;
  overlay: Overlay | null;
  report: ReportResponse | null;
  fitNonce: number;
  /** a part to bring into view on the canvas; n changes with every request */
  focus: { id: string; n: number } | null;
  tab: RightTab;
  aiTab: AiTab;
  whatIf: WhatIfTool;
  improve: ImproveTool;
  /** a surge level asked for from elsewhere (a "Try 3×" button); the surge tool runs it and clears it */
  surgeAsk: number | null;
  /** comparison view: one column per design reference; the first is the reference run */
  compareRefs: string[];
  server: ServerState;
  /** a button elsewhere asked for the cheapest design: the Architect starts as soon as its page is open */
  architectAsk: boolean;
  /** open the box for a requirement in the Architect */
  architectText: boolean;
  /** the run hash of the cheapest design the Architect has found, so that the Summary does not offer to look again */
  cheapestFound: string | null;
  /** the side panel is drawn wide, for tables */
  panelWide: boolean;
  toast: { text: string; tone: "info" | "error"; /** what else can be done about it, each on a button */ actions?: { label: string; run: () => void }[] } | null;
  /** the list of components is open: it covers the left of the canvas */
  paletteOpen: boolean;
  /** counts the times the verdict was asked about, so the Summary can point at its answer */
  lookNonce: number;
  /** step-ledger drawer: the AI run id to show */
  aiRun: string | null;
  prove: boolean;
  /** stress test slider: null when closed, else the peak multiplier shown */
  stress: number | null;
  /** guided tour step, null when no tour is running */
  tour: number | null;
  /** the signed-in person and their team; null until the server has answered */
  me: MeResponse | null;
  /** the saved design on the canvas. `arch` is the design as last saved: when it is not the current one, there are
   *  unsaved changes */
  saved: { id: string; name: string; version: number; arch: Architecture | null } | null;
  savedOpen: false | "list" | "save";
  teamOpen: boolean;
  accountOpen: boolean;
  aiSettingsOpen: boolean;
  /** is there an API key in this browser? The key itself stays in aiKey.ts */
  hasAiKey: boolean;
  /** what an import found, assumed and left out */
  imported: { from: string; notes: ImportNote[] } | null;
  calibrating: boolean;
  /** measurements of the running system on the canvas. sizes: what each part was when they were taken */
  observed: { from: string; sizes: Record<string, string>; parts: Observed } | null;
  /** side panel shown */
  panelOpen: boolean;
  /** undo/redo depth, for the toolbar buttons */
  history: { past: number; future: number };
  confidence: ConfidenceState | null;
  /** the result on screen is the fast run (no reliability pass); the pass's verdict comes from the worker */
  fullPending: boolean;
  /** the reliability pass's verdict for the design with this engine key (kept apart from `result`, so its arrival
   *  re-renders only the reliability line) */
  resilience: { key: string; value: Resilience } | null;
}

const LS_DESIGN = "systemcraft.design.v2";
const LS_SNAPSHOTS = "systemcraft.snapshots.v2";
/** how many saved versions one browser keeps */
export const MAX_SNAPSHOTS = 50;
/** where an earlier version put a design it could not read */
const LS_UNREAD = "systemcraft.design.unread";
/** there when the design in LS_DESIGN is one of a team */
const LS_TEAM = "systemcraft.design.team";
/** the id in My designs of the design in LS_DESIGN; empty when it is not one of them */
const LS_MINE = "systemcraft.design.mine";
/** the crash screen forgets the open design, and nothing else */
export const OPEN_DESIGN_KEYS = [LS_DESIGN, LS_TEAM, LS_MINE];
/** made with the first team design, gone at sign-out: an address of before then does not bring a team's design back */
const LS_PASS = "systemcraft.team.pass";
function teamPass(make = false): string {
  const ls = safeLS();
  let pass = ls?.getItem(LS_PASS) ?? "";
  if (!pass && make && ls) { pass = uuid(); try { ls.setItem(LS_PASS, pass); } catch { pass = ""; } }
  return pass || "-";
}
/** the pass this tab has worked under: when it is gone, someone signed out in another tab */
let seenPass = teamPass();
/** is the design on the canvas one of a team? */
let teamDesign = false;
/** The last steps of undo and the design they lead to, for a reload of this tab. */
const SS_HISTORY = "systemcraft.history.v1", KEPT_STEPS = 20;

/** What could not be written, by key: it is tried again with the next save, and whenever something was deleted. */
const failed = new Map<string, string>();
/** Keeps something in this browser. When it is full or refuses, the person is told once, while there is time to download. */
function keep(key: string, text: string): boolean {
  try {
    const ls = safeLS();
    if (!ls) throw new Error("storage is turned off");
    ls.setItem(key, text); failed.delete(key); return true;
  } catch {
    if (!failed.size && typeof window !== "undefined") setTimeout(() => toast("This browser could not save your work: its storage is full or turned off. Use Download all under My designs to keep a copy.", "error"), 0);
    failed.set(key, text);
    return false;
  }
}
const retryFailed = () => { for (const [key, text] of [...failed]) keep(key, text); };
/** the design has changed since it was last kept */
let unkept = false;
/** a record that must be stored before LS_DESIGN, the only other copy, is written over */
let holdFor = "";
const HASH_KEY = "design=";
// worker handles, declared before the store's first state (which already starts a full run in a worker)
const CONFIDENCE_DELAY_MS = 400;
let confTimer: ReturnType<typeof setTimeout> | undefined;
const workers: Partial<Record<"resilience" | "confidence", Worker | null>> = {};

// ---------- helpers ----------
export function clone<T>(x: T): T {
  return typeof structuredClone === "function" ? structuredClone(x) : JSON.parse(JSON.stringify(x));
}

export function newId(prefix = "id"): string {
  return `${prefix}_${uuid().slice(0, 8)}`;
}

// ---------- base64url design links ----------
export function encodeArch(a: Architecture): string {
  const bytes = new TextEncoder().encode(JSON.stringify(stamped(a)));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeArch(s: string): Architecture {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return normalizeArch(JSON.parse(new TextDecoder().decode(bytes)));
}

export function shareUrl(a: Architecture): string {
  return `${window.location.origin}${PAGES.editor.path}#${HASH_KEY}${encodeArch(a)}`;
}
/** A link that opens the report of this design. */
export const reportUrl = (a: Architecture): string => `${window.location.origin}${PAGES.report.path}#${HASH_KEY}${encodeArch(a)}`;

/** The other flags carried in the hash next to the design (for example `notour`), kept when the URL is rewritten. */
function hashFlags(): string[] {
  if (typeof window === "undefined") return [];
  return window.location.hash.replace(/^#/, "").split("&").filter((p) => p && !p.startsWith(HASH_KEY));
}

/** True when the page was opened with `#notour` (alone or next to a design link). */
export function hasHashFlag(flag: string): boolean {
  return hashFlags().includes(flag);
}

/** the message for a design from a newer version, or null for any other problem */
const newerReason = (e: unknown): string | null => ((e as { newer?: true }).newer ? (e as Error).message : null);

/** The design of a shared link; null without one. Throws when the link's design cannot be read. */
function archFromHash(): Architecture | null {
  if (typeof window === "undefined") return null;
  const part = window.location.hash.replace(/^#/, "").split("&").find((p) => p.startsWith(HASH_KEY));
  if (!part) return null;
  const enc = part.slice(HASH_KEY.length);
  if (enc.length > MAX_HASH_CHARS) throw new Error("The link is too long.");
  try { return decodeArch(enc); } catch (e) { throw new Error(newerReason(e) ?? "The link is damaged or cut short."); }
}

/** Limits shared with the engine (DESIGN_TOO_LARGE): bigger designs are refused on import rather than stored. */
const MAX_NODES = 200, MAX_EDGES = 400, MAX_HASH_CHARS = 400_000;

const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : fallback);
const finite = (v: unknown, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
};
const TRAFFIC_WORDS: Record<string, "read" | "write" | "both"> = { read: "read", reads: "read", write: "write", writes: "write", both: "both", all: "both", any: "both", "read/write": "both", readwrite: "both" };
const plainObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/**
 * Validate an imported/decoded object into an Architecture. v1 files load as they are: the engine maps legacy
 * fields (ops/fanout/weight/callsPerRequest, readReplicas, peakHoursPerDay) when it normalises its input.
 * Anything React renders (ids, labels, names) is coerced to a string and positions to finite numbers, so a hostile
 * or corrupt link cannot crash the page.
 */
export function normalizeArch(x: unknown): Architecture {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("this file does not hold a design");
  const o = x as Partial<Architecture> & Record<string, unknown>;
  if (!Array.isArray(o.nodes)) throw new Error("this file has no list of components (\"nodes\"), so it is not a SystemCraft design");
  if (!Array.isArray(o.edges)) throw new Error("this file has no list of connections (\"edges\"), so it is not a SystemCraft design");
  if (o.nodes.length > MAX_NODES) throw new Error(`the design has ${o.nodes.length} components, and the limit is ${MAX_NODES}`);
  if (o.edges.length > MAX_EDGES) throw new Error(`the design has ${o.edges.length} connections, and the limit is ${MAX_EDGES}`);
  const newer = newerFormat(o);
  if (newer) throw Object.assign(new Error(newer), { newer: true });
  const seen = new Set<string>();
  const nodes: ArchNode[] = o.nodes.map((n, i) => {
    if (!n || typeof n !== "object" || typeof n.id !== "string" || typeof n.type !== "string") throw new Error(`component ${i + 1} has no id or no type`);
    if (seen.has(n.id)) throw new Error(`two components have the same id, ${n.id}`);
    seen.add(n.id);
    const t = getType(n.type);
    const tier = plainObject(n.tier);
    const pos = plainObject(n.position);
    const node: ArchNode = {
      ...n,
      label: str(n.label, t?.label ?? n.id),
      tier: { instanceSize: str(tier.instanceSize, t?.defaultTier ?? ""), replicas: Math.max(1, Math.round(finite(tier.replicas, 1))) },
      config: { ...plainObject(n.config) } as ArchNode["config"],
    };
    if (n.position !== undefined) node.position = { x: finite(pos.x, autoPosition(i).x), y: finite(pos.y, autoPosition(i).y) };
    return node;
  });
  const edges: ArchEdge[] = o.edges.map((e, i) => {
    if (!e || typeof e !== "object" || typeof e.from !== "string" || typeof e.to !== "string") throw new Error(`connection ${i + 1} does not say what it connects ("from" and "to")`);
    const { id: _legacyId, ...rest } = e;
    // other tools write "reads", "all": the words mean one thing only
    const word = typeof rest.traffic === "string" ? TRAFFIC_WORDS[(rest.traffic as string).trim().toLowerCase()] : undefined;
    if (word) rest.traffic = word;
    return { ...rest, id: edgeId(e), mode: e.mode === "async" ? "async" : "sync" };
  });
  const w = (o.workload ?? {}) as Partial<Architecture["workload"]>;
  const c = (o.constraints ?? {}) as Partial<Architecture["constraints"]>;
  return {
    ...(o as object),
    schemaVersion: SCHEMA_VERSION,
    id: typeof o.id === "string" ? o.id : newId("design"),
    ...(o.name !== undefined ? { name: str(o.name, "Untitled design") } : {}),
    nodes,
    edges,
    workload: { ...w, rps: w.rps ?? 100, readRatio: w.readRatio ?? 0.8, avgPayloadKB: w.avgPayloadKB ?? 2 },
    constraints: { ...c, budgetMonthlyUSD: c.budgetMonthlyUSD ?? null, maxLatencyMs: c.maxLatencyMs ?? null },
    profile: o.profile === "advanced" || o.profile === "production" ? o.profile : "standard",
    priceBookVersion: o.priceBookVersion ?? BASE_PRICE_BOOK.version,
    capacityModelVersion: o.capacityModelVersion ?? CAPACITY_MODEL_VERSION,
  } as Architecture;
}

const EXAMPLE_KEYS = () => EXAMPLES.map((x) => contentKey(normalizeArch(x.build())));
/** What an entry of the tab's history says about its design. `team`: it is a team's, and the pass of that time. `ahead`: the
 *  address holds edits that could not be stored. */
interface Entry { mine?: string | null; team?: string; ahead?: true; /** the page load and the opening it was written for */ load?: string; opening?: number }
const LOAD = uuid();
const entryNow = (): Entry | null => (typeof window === "undefined" ? null : (window.history?.state as Entry | null) ?? null);
/** a team's design from before a sign-out */
const goneEntry = (e: Entry | null): boolean => !!e?.team && e.team !== teamPass();
const entryOf = (): Entry => ({ mine: state.mine, load: LOAD, opening: opened, ...(teamDesign ? { team: (seenPass = teamPass(true)) } : {}), ...(state.mine && failed.has(DESIGN_KEY + state.mine) ? { ahead: true as const } : {}) });
/** the design this tab showed before a reload, for a page whose address does not hold it */
function tabDesign(): Architecture | null {
  try { const raw = sessionStorage.getItem(SS_HISTORY); return raw ? normalizeArch((JSON.parse(raw) as { now: unknown }).now) : null; } catch { return null; }
}

/** The design to open. `adopt`: one from before there was a list, which goes into the list whatever opens now. */
interface Start { arch: Architecture; mine: string | null; team: boolean; ahead?: true; adopt: Architecture | null; shared: boolean; problems: string[]; aside: number }
function initialArch(designs: MyDesign[]): Start {
  let saved: Architecture | null = null, aside = 0;
  const problems: string[] = [], ls = safeLS(), raw = ls?.getItem(LS_DESIGN), kept = ls?.getItem(LS_MINE) ?? null, savedTeam = ls?.getItem(LS_TEAM) === "1";
  if (raw) {
    try { saved = normalizeArch(JSON.parse(raw)); }
    catch (e) {
      // it is about to be saved over: a design from a newer version is kept among My designs until that version is back
      const newer = newerReason(e);
      if (newer) {
        if (!kept || ls!.getItem(DESIGN_KEY + kept) === null) {
          const key = DESIGN_KEY + newId("d");
          if (!keep(key, JSON.stringify({ at: new Date().toISOString(), ...(savedTeam ? { team: true } : {}), arch: JSON.parse(raw) }))) holdFor = key;
          aside = 1;
        }
        problems.push(`Your saved design was not opened, and is kept in this browser. ${newer}`);
      }
    }
  }
  const adopt = saved && kept === null && saved.nodes.length > 0 && !EXAMPLE_KEYS().includes(contentKey(saved)) ? saved : null;
  const rest = { adopt, shared: false, problems, aside };
  const listed = (d: MyDesign): Start => ({ arch: d.arch, mine: d.id, team: !!d.team, ...rest });
  const byId = (id: string | null | undefined) => designs.find((d) => d.id === id);
  const entry = entryNow(), gone = goneEntry(entry), here = byId(entry?.mine);
  let shown: Architecture | null = null;
  if (!gone) {
    try { shown = archFromHash(); } catch (e) { problems.push(`The shared design was not opened. ${(e as Error).message}`); }
    if (!shown && entry) shown = tabDesign();
  }
  if (entry?.ahead && entry.mine && shown) return { arch: shown, mine: entry.mine, team: !!entry.team, ahead: true, ...rest };
  if (here) return listed(here);
  if (shown) {
    const key = contentKey(shown), same = designs.find((d) => contentKey(d.arch) === key), last = !!saved && contentKey(saved) === key;
    if (same) return listed(same);
    return { arch: shown, mine: null, team: entry ? !!entry.team : last && savedTeam, ...rest, shared: !entry && !!saved && !last };
  }
  const last = byId(kept);
  return last ? listed(last) : { arch: saved ?? EXAMPLES[0].build(), mine: null, team: !!saved && savedTeam, ...rest };
}

/** A design kept aside by an older version, once this one can read it. */
function takeUnread(): Architecture | null {
  const ls = safeLS(), raw = ls?.getItem(LS_UNREAD);
  if (!raw) return null;
  try { const a = normalizeArch(JSON.parse(raw)); ls!.removeItem(LS_UNREAD); return a; } catch { return null; }
}

/** saved versions written by a newer version: not shown, and written back as they are */
const unreadSnapshots: unknown[] = [];
function loadSnapshots(): Snapshot[] {
  try {
    const raw = safeLS()?.getItem(LS_SNAPSHOTS);
    const v = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(v)) return [];
    // a corrupt snapshot is dropped rather than allowed to crash the comparison view
    return v.flatMap((s): Snapshot[] => {
      try {
        if (!s || typeof s !== "object" || typeof s.id !== "string") return [];
        return [{ id: s.id, name: str(s.name, "Snapshot"), at: str(s.at, ""), arch: normalizeArch(s.arch), ...(s.team === true ? { team: true } : {}) }];
      } catch (e) { if (newerReason(e)) unreadSnapshots.push(s); return []; }
    });
  } catch { return []; }
}

// ---------- engine run ----------
function engineKey(a: Architecture): string {
  return JSON.stringify({ ...a, nodes: a.nodes.map(({ position: _p, ...rest }) => rest) });
}

export function safeRun(a: Architecture, opts: RunOptions = {}): EngineResult {
  try {
    return runEngine(a, opts);
  } catch (e) {
    // The engine is pure; if it throws on a malformed design, show it as INVALID rather than crash the UI.
    const runId = "run_error";
    const msg = `Engine error: ${(e as Error).message}`;
    const na = (unit: string, id?: string): PValue => ({ id, value: null, unit, state: "NOT_APPLICABLE", formula: "engine error", inputs: {}, source: "engine", runId });
    return {
      runId, runHash: "", resultDigest: "", engineVersion: "?", modelVersion: "?", profile: a.profile,
      priceBookVersion: a.priceBookVersion, capacityModelVersion: a.capacityModelVersion,
      issues: [{ severity: "error", code: "ENGINE_ERROR", message: msg }],
      nodes: [], edges: [], costLines: [],
      monthlyCost: na("usd_per_month", "total.cost"), costAlways: na("usd_per_month", "total.cost.always"), costDuringPeak: na("usd_per_month", "total.cost.during_peak"),
      latency: { mean: na("ms", "path.worst.latency"), expected: na("ms", "path.expected.latency"), p95: na("ms"), p99: na("ms"), criticalPath: [], budgetShare: [] },
      checks: [],
      verdict: "INVALID",
      feasibility: { utilisationOk: false, drainOk: false, latencyOk: false, budgetOk: false, reasons: [msg], bindingNodeIds: [], peakRps: na("rps"), latencyUsed: na("ms") },
      reliability: { availability: na("ratio"), spofNodeIds: [], resilient: null, resilienceNotes: [], noisyNeighbourNodeIds: [] },
      figures: {},
      selfChecks: { loadBalance: false, costsSum: false, notes: [msg] },
    };
  }
}

/**
 * Results for a design. With a worker available, the main thread runs the engine without its reliability pass (about
 * a tenth of the time on a large design) and the worker sends the full run moments later; without one (tests, old
 * browsers) the full run happens here.
 */
function computeResults(a: Architecture): Pick<AppState, "result" | "standardResult" | "fullPending"> {
  const w = typeof window !== "undefined" ? getWorker("resilience") : null;
  const opts: RunOptions = w ? { skipReliability: true } : {};
  const result = safeRun(a, opts);
  const standardResult = a.profile === "advanced" ? safeRun({ ...a, profile: "standard" }, opts) : null;
  // requireN1 makes the engine run the pass anyway, so there is nothing left to fetch
  if (w && result.verdict !== "INVALID" && result.reliability.resilient === null) {
    w.postMessage({ kind: "resilience", key: engineKey(a), arch: a });
    return { result, standardResult, fullPending: true };
  }
  return { result, standardResult, fullPending: false };
}

// ---------- store ----------
const library0 = readDesigns(normalizeArch);
const start0 = initialArch(library0.designs), arch0 = start0.arch;
teamDesign = start0.team;
let lastKey = engineKey(arch0);
let state: AppState = {
  page: pageAt(typeof window === "undefined" ? "/" : window.location.pathname),
  arch: arch0,
  mine: start0.mine,
  opening: 0,
  designs: library0.designs,
  unreadDesigns: library0.unread + start0.aside,
  ...computeResults(arch0),
  selection: null,
  snapshots: loadSnapshots(),
  why: null,
  overlay: null,
  report: null,
  fitNonce: 0,
  focus: null,
  tab: "results",
  aiTab: "advisor",
  whatIf: "home",
  improve: "home",
  surgeAsk: null,
  compareRefs: ["current"],
  server: { status: "checking" },
  architectAsk: false,
  architectText: false,
  cheapestFound: null,
  panelWide: false,
  toast: null,
  paletteOpen: false,
  lookNonce: 0,
  aiRun: null,
  prove: false,
  stress: null,
  tour: null,
  // on a phone-sized screen the panel would cover the whole canvas, so it starts closed there
  panelOpen: typeof window === "undefined" || window.innerWidth >= 900,
  history: { past: 0, future: 0 },
  me: null,
  saved: null,
  savedOpen: false,
  teamOpen: false,
  accountOpen: false,
  aiSettingsOpen: false,
  hasAiKey: false,
  imported: null,
  calibrating: false,
  observed: null,
  confidence: null,
  fullPending: false,
  resilience: null,
};

const listeners = new Set<() => void>();
let runQueued = false;
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const PERSIST_DELAY_MS = 250;

/**
 * Re-run the engine after design changes, once per burst: in a microtask, so a burst of changes in one event costs one
 * run, and the screen updates in the same frame. (It used requestAnimationFrame, which fires 37–53 ms late in headless
 * Chromium and up to a frame late elsewhere; the main-thread run is now a few milliseconds, so waiting buys nothing.)
 */
function scheduleRun() {
  if (runQueued) return;
  runQueued = true;
  const flush = () => {
    runQueued = false;
    const a = state.arch;
    const key = engineKey(a);
    if (key !== lastKey) {
      lastKey = key;
      // the stress test redraws its own overlay for the new design (StressTest's effect on `arch`); keep it
      const keep = state.stress !== null && !!state.overlay?.label.includes(STRESS_LABEL);
      state = { ...state, ...computeResults(a), overlay: keep ? state.overlay : null, confidence: pendingConfidence(a) };
    }
    emit();
    // the URL and saved copy need not change on every keystroke
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, PERSIST_DELAY_MS);
  };
  if (typeof queueMicrotask === "function") queueMicrotask(flush); else void Promise.resolve().then(flush);
}

/** Overlay labels the stress test owns (see canvas/StressTest.tsx). */
export const STRESS_LABEL = " normal traffic";

/** the design as it was opened or last kept in My designs: nothing to write while it is this one */
let keptArch: Architecture | null = start0.ahead ? null : arch0;

/** Keeps the design on the canvas in this browser. */
function keepNow() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = undefined; }
  unkept = false;
  const a = state.arch;
  keepMine(a);
  retryFailed();
  if (!failed.has(holdFor)) {
    keep(LS_DESIGN, JSON.stringify(stamped(a)));
    keep(LS_MINE, state.mine ?? "");
    if (teamDesign) keep(LS_TEAM, "1"); else safeLS()?.removeItem(LS_TEAM);
  }
  keepHistory(a);
}
function persist() {
  keepNow();
  writeAddress();
}
/** Before another design or page takes its place: an edit of the last moment is kept too. */
const flush = () => { if (unkept) persist(); };

/** An example, a shared design or a blank canvas joins My designs with its first real change. */
function keepMine(a: Architecture) {
  if (a === keptArch) return;
  if (!state.mine && (!a.nodes.length || (keptArch && engineKey(a) === engineKey(keptArch)))) return;
  keptArch = a;
  putDesign({ id: state.mine ?? newId("d"), arch: a, at: new Date().toISOString(), ...(teamDesign ? { team: true } : {}) }, true);
}
function putDesign(d: MyDesign, open = false): boolean {
  const ok = keep(DESIGN_KEY + d.id, designText(d));
  setState({ designs: withDesign(state.designs, d), ...(open ? { mine: d.id } : {}) });
  return ok;
}

const NO_TOUR = hasHashFlag("notour") ? ["notour"] : [];
/** What the address says about a page. The editor's holds the design, so that copying it shares the design. */
function addressOf(page: Page): string {
  const { search } = window.location;
  if (page !== "editor") return `${PAGES[page].path}${search}`;
  const flags = state.page === "editor" ? hashFlags() : NO_TOUR;
  return `${PAGES.editor.path}${search}#${[`${HASH_KEY}${encodeArch(state.arch)}`, ...flags].join("&")}`;
}
function writeAddress() {
  try {
    const { pathname, search, hash } = window.location;
    // the other pages keep the address they were opened with, as the link to a report holds its design
    const url = state.page === "editor" || goneEntry(entryNow()) ? addressOf(state.page) : `${pathname}${search}${hash}`;
    window.history.replaceState(entryOf(), "", url);
  } catch { /* an address too long for the browser */ }
}

/** Opens a page of the app, as a step that Back returns from. */
export function go(page: Page) {
  if (page === state.page) return;
  flush();
  try { window.history.pushState(entryOf(), "", addressOf(page)); } catch { /* the page opens all the same */ }
  setState({ page, tour: null, paletteOpen: false });
}

/** Back, Forward, or a link pasted into the address: opens the page and the design that the address names. */
function followAddress() {
  if (unkept) keepNow();
  const page = pageAt(window.location.pathname), entry = entryNow(), ours = entry?.load === LOAD;
  // the design may have joined the list since the entry was written
  const id = (ours && mineOf.get(entry.opening!)) || entry?.mine, d = id ? state.designs.find((x) => x.id === id) : undefined;
  if (page !== state.page) setState({ page, tour: null, paletteOpen: false });
  // it is the design on the canvas already, or a page about no design in particular
  if ((ours && entry.opening === opened) || page === "designs" || page === "new" || page === "help") { writeAddress(); return; }
  if (d) { if (d.id !== state.mine) openDesign(d.id); return; }
  if (goneEntry(entry)) { writeAddress(); return; }
  try { const a = archFromHash(); if (a && engineKey(a) !== engineKey(state.arch)) openShared(a, !!entry?.team); }
  catch (e) { toast(`The shared design was not opened. ${(e as Error).message}`, "error"); }
}

// ---------- workers: the full engine run and the confidence estimate ----------

function getWorker(kind: "resilience" | "confidence"): Worker | null {
  if (workers[kind] !== undefined) return workers[kind]!;
  let w: Worker | null = null;
  try {
    w = typeof Worker === "function" ? new Worker(new URL("./confidence.worker.ts", import.meta.url), { type: "module" }) : null;
    w?.addEventListener("message", (e: MessageEvent<WorkerReply>) => {
      const m = e.data;
      if (m.kind === "confidence") settleConfidence(m.key, m.value);
      else settleResilience(m.key, m.value);
    });
    w?.addEventListener("error", () => { workers[kind] = null; if (kind === "resilience" && state.fullPending) setState({ ...computeFullHere(state.arch) }); });
  } catch { w = null; }
  workers[kind] = w;
  return w;
}

/** The reliability pass's verdict arrives from the worker, for the design as it was then. */
function settleResilience(key: string, value: Resilience | null) {
  if (engineKey(state.arch) !== key) return;
  if (!value) { setState({ ...computeFullHere(state.arch) }); return; }
  setState({ resilience: { key, value }, fullPending: false });
}

/** The reliability verdict for a result on screen: its own, or the worker's for the current design. */
export function resilienceOf(s: AppState, r: EngineResult): Resilience | null {
  if (r.reliability.resilient !== null) return r.reliability;
  return r === s.result && s.resilience && s.resilience.key === engineKey(s.arch) ? s.resilience.value : null;
}

function computeFullHere(a: Architecture): Pick<AppState, "result" | "standardResult" | "fullPending"> {
  return { result: safeRun(a), standardResult: a.profile === "advanced" ? safeRun({ ...a, profile: "standard" }) : null, fullPending: false };
}

function settleConfidence(key: string, value: ConfidenceResult | null) {
  if (state.confidence?.key !== key) return; // the design changed since: a newer estimate is on its way
  setState({ confidence: { key, status: "ready", value } });
}

/** Mark the estimate pending and start it once edits settle (the worker, or here when there is none, as in tests). */
function pendingConfidence(a: Architecture): ConfidenceState | null {
  const key = engineKey(a);
  if (state?.confidence?.key === key) return state.confidence;
  if (confTimer) clearTimeout(confTimer);
  confTimer = setTimeout(() => {
    const w = getWorker("confidence");
    if (w) { w.postMessage({ kind: "confidence", key, arch: a }); return; }
    let value: ConfidenceResult | null = null;
    try { value = confidence(a); } catch { value = null; }
    settleConfidence(key, value);
  }, CONFIDENCE_DELAY_MS);
  return { key, status: "pending", value: null };
}

// ---------- undo / redo of design edits ----------
const HISTORY_LIMIT = 100;
let past: Architecture[] = [];
let future: Architecture[] = [];
/** Edits within this window (dragging a node, typing a name) collapse into one undo step. */
const COALESCE_MS = 600;
let lastPushAt = 0;
/** true while undo/redo moves through history, so the move itself is not recorded */
let historyMove = false;

/**
 * Every design opened gets a number, and each step in the history remembers its own, so that undoing past "open another
 * design" also goes back to that design's saved copy: Save then cannot write one design over another.
 */
let opened = 0, openedLast = 0;
const openedOf = new WeakMap<Architecture, number>();
const savedOf = new Map<number, AppState["saved"]>();
const mineOf = new Map<number, string | null>();
const teamOf = new Map<number, boolean>();
/** Notes what belongs to the design on the canvas, before another takes its place. */
function noteOpen() {
  openedOf.set(state.arch, opened);
  savedOf.set(opened, state.saved);
  mineOf.set(opened, state.mine);
  teamOf.set(opened, teamDesign);
}
/** the measurements each step had, as a change made from a review uses them up */
const observedOf = new WeakMap<Architecture, AppState["observed"]>();
function moveTo(a: Architecture): Pick<AppState, "arch" | "saved" | "observed" | "overlay" | "mine" | "opening"> {
  openedOf.set(state.arch, opened);
  const n = openedOf.get(a) ?? opened;
  if (n === opened) return { arch: a, saved: state.saved, observed: observedOf.get(a) ?? state.observed, overlay: null, mine: state.mine, opening: opened };
  // back in the design before this one, as it is now: another tab may have changed it since. One that was deleted is kept again
  flush();
  noteOpen();
  const was = mineOf.get(n) ?? null, now = state.designs.find((d) => d.id === was);
  // a record that is there but not in the list is from a newer version of the app, and stays as it is
  const mine = was && !now && safeLS()?.getItem(DESIGN_KEY + was) ? null : was, arch = now && contentKey(now.arch) !== contentKey(a) ? now.arch : a;
  openedOf.set(arch, n);
  opened = n;
  teamDesign = teamOf.get(n) ?? false;
  keptArch = mine && !now ? null : arch;
  return { arch, saved: savedOf.get(n) ?? null, observed: observedOf.get(arch) ?? null, overlay: null, mine, opening: n };
}

function remember(prev: Architecture) {
  const now = Date.now();
  if (now - lastPushAt > COALESCE_MS || !past.length) {
    past = [...past, prev].slice(-HISTORY_LIMIT);
  }
  lastPushAt = now;
  future = [];
}

/** A reload keeps the last steps of undo, in this tab only. Steps from before another design was opened are left out: they
 *  belong to another saved copy, and saving them over this one would lose work. */
function keepHistory(a: Architecture) {
  try { sessionStorage.setItem(SS_HISTORY, JSON.stringify({ now: a, past: past.filter((p) => (openedOf.get(p) ?? opened) === opened).slice(-KEPT_STEPS) })); }
  catch { try { sessionStorage.removeItem(SS_HISTORY); } catch { /* private mode */ } }
}
/** Takes the kept steps back, when the page opens on the design they lead to. */
function restoreHistory() {
  try {
    const raw = sessionStorage.getItem(SS_HISTORY);
    if (!raw) return;
    const kept = JSON.parse(raw) as { now: unknown; past: unknown[] };
    if (engineKey(normalizeArch(kept.now)) !== engineKey(normalizeArch(state.arch))) return;
    past = kept.past.map(normalizeArch);
    for (const p of past) openedOf.set(p, opened);
    state = { ...state, history: { past: past.length, future: 0 } };
  } catch { /* nothing kept, or not readable: undo starts empty */ }
}

export function canUndo(): boolean { return past.length > 0; }
export function canRedo(): boolean { return future.length > 0; }

/** The selection, when its part or connection is in the design; what is gone cannot be looked at. */
export function selected(a: Architecture, sel: Selection): Selection {
  if (!sel) return null;
  return (sel.kind === "node" ? a.nodes.some((n) => n.id === sel.id) : a.edges.some((e) => edgeId(e) === sel.key)) ? sel : null;
}
/** Undo and redo: a part or connection that the step takes away was open in the panel, which goes back to the Summary. */
function closeGone(to: Architecture): Partial<AppState> {
  return state.selection && !selected(to, state.selection) ? { selection: null, ...(state.tab === "inspect" ? { tab: "results" as const } : {}) } : {};
}

/** Parts that come back or go away can be off screen: bring the design into view, unless the same parts stay. */
function refit(to: Architecture): Pick<typeof state, "fitNonce"> | Record<string, never> {
  const ids = (a: Architecture) => a.nodes.map((n) => n.id).sort().join();
  return ids(to) === ids(state.arch) ? {} : { fitNonce: state.fitNonce + 1 };
}

export function undo() {
  const prev = past[past.length - 1];
  if (!prev) return;
  past = past.slice(0, -1);
  future = [...future, state.arch];
  lastPushAt = 0;
  historyMove = true;
  setState({ ...moveTo(prev), ...refit(prev), ...closeGone(prev), toast: null }); // a message about the design left behind goes with it
  historyMove = false;
}

export function redo() {
  const next = future[future.length - 1];
  if (!next) return;
  future = future.slice(0, -1);
  past = [...past, state.arch];
  lastPushAt = 0;
  historyMove = true;
  setState({ ...moveTo(next), ...refit(next), ...closeGone(next) });
  historyMove = false;
}

function emit() {
  for (const l of listeners) l();
}

export function getState(): AppState {
  return state;
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  const prevArch = state.arch, prevObserved = state.observed;
  if (!openedOf.has(prevArch)) openedOf.set(prevArch, opened);
  state = { ...state, ...p };
  if (state.arch !== prevArch) {
    unkept = true;
    observedOf.set(prevArch, prevObserved);
    if (!historyMove) remember(prevArch);
    state = { ...state, history: { past: past.length, future: future.length } };
    scheduleRun(); // it emits once the new results are in, so the screen never shows a design with stale figures
    return;
  }
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useStore<T>(sel: (s: AppState) => T): T {
  // a selector that builds a new array or object on each call would re-render forever; keep the previous value
  // whenever the new one holds the same items
  const prev = useRef<T>(undefined as T);
  const get = () => {
    const v = sel(state);
    if (!shallowEqual(prev.current, v)) prev.current = v;
    return prev.current;
  };
  return useSyncExternalStore(subscribe, get, get);
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", followAddress);
  window.addEventListener("hashchange", followAddress);
  // another tab has changed My designs, or signed out
  window.addEventListener("storage", (e) => {
    if (e.key === LS_PASS && e.newValue) seenPass = e.newValue;
    else if (e.key === null || e.key === LS_PASS || e.key === LS_SNAPSHOTS || e.key.startsWith(DESIGN_KEY)) syncTabs(e.key);
  });
  // a page that the browser had put aside has missed those events
  window.addEventListener("pageshow", (e) => { if (e.persisted) syncTabs(null); });
  restoreHistory(); // before the first save, which writes over what was kept
  if (start0.adopt) {
    const id = newId("d"), arch = start0.adopt;
    if (!putDesign({ id, arch, at: new Date().toISOString(), ...(safeLS()?.getItem(LS_TEAM) === "1" ? { team: true } : {}) })) holdFor = DESIGN_KEY + id;
    if (!state.mine && contentKey(arch) === contentKey(arch0)) state = { ...state, mine: id };
  }
  persist();
  // the window narrows to phone or tablet size: close the side panel, which would cover the canvas there
  window.matchMedia?.("(max-width: 899px)").addEventListener("change", (e) => { if (e.matches && state.panelOpen) setState({ panelOpen: false }); });
  // saving is debounced; never lose the last edit when the tab is closed or hidden
  window.addEventListener("pagehide", flush);
  state = { ...state, confidence: pendingConfidence(arch0) };
  const unread = takeUnread();
  if (unread) putDesign({ id: newId("d"), arch: unread, at: new Date().toISOString() });
  if (start0.problems.length) setTimeout(() => toast(start0.problems.join(" "), "error"), 0);
  else if (start0.shared && !failed.size) setTimeout(() => toast("Opened the shared design. Your own designs are under My designs."), 0);
}

// ---------- My designs ----------
/** Another tab has changed what is stored under a key; null = anything may have changed. */
function syncTabs(key: string | null) {
  if (seenPass !== "-" && teamPass() !== seenPass) {
    seenPass = "-";
    if (teamDesign || [...teamOf.values()].some(Boolean) || [...state.designs, ...state.snapshots].some((x) => x.team)) clearTeamWork();
  }
  // each tab writes the whole list of versions, so it has to know those of the others
  if ((key === null || key === LS_SNAPSHOTS) && !failed.has(LS_SNAPSHOTS)) { unreadSnapshots.length = 0; setState({ snapshots: loadSnapshots() }); }
  if (key === null || key.startsWith(DESIGN_KEY)) syncDesigns();
}
/** Reads My designs again. The open one is taken over too, so that this tab does not write an older state over it. */
function syncDesigns() {
  const r = readDesigns(normalizeArch), was = state.designs.find((d) => d.id === state.mine);
  // what this tab could not store is newer than what is there
  const designs = state.designs.filter((d) => failed.has(DESIGN_KEY + d.id)).reduce(withDesign, r.designs), open = designs.find((d) => d.id === state.mine);
  setState({ designs, unreadDesigns: r.unread });
  // a newer version of the app has saved the open design: edits here become a design of their own
  if (state.mine && !open && safeLS()?.getItem(DESIGN_KEY + state.mine)) setState({ mine: null });
  if (!open || (unkept && state.arch !== keptArch) || open.at === was?.at) return;
  keptArch = open.arch;
  setState({ arch: open.arch });
}
/** Puts a design of My designs on the canvas. */
export function openDesign(id: string) {
  const d = state.designs.find((x) => x.id === id);
  if (!d || id === state.mine) return;
  loadArch(d.arch, { fit: true, mine: d });
}
/** A design from a link: one of My designs when it is the same, otherwise as a visitor to it. */
function openShared(a: Architecture, team = false) {
  const key = contentKey(a), same = state.designs.find((d) => contentKey(d.arch) === key);
  if (same) openDesign(same.id); else loadArch(a, { fit: true, team });
}
/** Opens a design that the person made or brought: it is in My designs at once. */
export function loadOwn(a: Architecture) {
  loadArch(a, { fit: true });
  keptArch = null;
  flush();
}
export function duplicateDesign(id: string) {
  const d = state.designs.find((x) => x.id === id);
  if (d) putDesign({ ...d, id: newId("d"), arch: { ...clone(d.arch), name: `${d.arch.name || "Untitled design"} (copy)` }, at: new Date().toISOString() });
}
/** Deletes a design. The open one gives way to the next in the list, or to an example. Returns what brings it back. */
export function deleteDesign(id: string): () => void {
  flush();
  const d = state.designs.find((x) => x.id === id), open = state.mine === id;
  if (!d) return () => {};
  if (open) { const next = state.designs.find((x) => x.id !== id); if (next) openDesign(next.id); else loadArch(EXAMPLES[0].build(), { fit: true }); flush(); }
  forgetDesign(id);
  return () => { putDesign(d); if (open) openDesign(id); };
}
function forgetDesign(id: string) {
  dropDesign(id);
  failed.delete(DESIGN_KEY + id);
  retryFailed(); // there is room now
  setState((s) => { const refs = s.compareRefs.filter((r) => r !== `design:${id}`); return { designs: s.designs.filter((x) => x.id !== id), compareRefs: refs.length ? refs : ["current"] }; });
}
/** Which design is on the canvas, for work that ends later. */
export const openNow = () => ({ opening: opened, mine: state.mine, arch: state.arch });
/** `sent` is saved for the team now, so its copy in this browser goes. Meanwhile it may have been edited, or another design opened. */
export function savedForTeam(from: ReturnType<typeof openNow>, saved: { id: string; name: string; version: number }) {
  const here = from.opening === opened, id = here ? state.mine : mineOf.get(from.opening) ?? null, d = state.designs.find((x) => x.id === id);
  const same = here ? state.arch === from.arch : !d || contentKey(d.arch) === contentKey(from.arch), link = { ...saved, arch: from.arch };
  if (here) { teamDesign = true; setState({ saved: link }); } else { teamOf.set(from.opening, true); savedOf.set(from.opening, link); }
  if (!same) { if (d) putDesign({ ...d, team: true }); }
  else {
    if (here) { keptArch = state.arch; setState({ mine: null }); } else mineOf.set(from.opening, null);
    if (id) forgetDesign(id);
  }
  if (here) persist();
}

// ---------- actions ----------
export function updateArch(fn: (a: Architecture) => Architecture | void) {
  const a = clone(state.arch);
  const r = fn(a);
  setState({ arch: r ?? a });
}

export function updateNode(id: string, fn: (n: ArchNode) => void) {
  updateArch((a) => { const n = a.nodes.find((x) => x.id === id); if (n) fn(n); });
}

export function updateEdge(key: string, fn: (e: ArchEdge) => void) {
  updateArch((a) => { const e = a.edges.find((x) => edgeId(x) === key); if (e) fn(e); });
}

export function loadArch(a: Architecture, opts: { fit?: boolean; keepSelection?: boolean; mine?: MyDesign; team?: boolean } = {}) {
  // a different design is on the canvas now, so Save must not write it over the one that was open
  flush();
  noteOpen();
  opened = ++openedLast;
  teamDesign = !!(opts.mine?.team || opts.team);
  lastPushAt = 0; // always an undo step of its own
  const next = clone(a);
  keptArch = next;
  setState((s) => ({ arch: next, mine: opts.mine?.id ?? null, opening: opened, saved: null, observed: null, selection: opts.keepSelection ? s.selection : null, overlay: null, stress: null, toast: null, fitNonce: opts.fit ? s.fitNonce + 1 : s.fitNonce, paletteOpen: a.nodes.length ? false : s.paletteOpen }));
  // another design starts at the top of its Summary
  if (opts.fit && typeof document !== "undefined") requestAnimationFrame(() => { for (const el of document.querySelectorAll("[data-tour=panel] .sc-scroll")) el.scrollTop = 0; });
}

/** Replace the design with `b` (e.g. a scenario or Architect result) but keep layout positions where nodes survive. */
export function applyDesign(b: Architecture, opts: { keepWorkload?: boolean } = {}) {
  const cur = state.arch;
  const pos = new Map(cur.nodes.map((n) => [n.id, n.position]));
  const next = clone(b);
  next.nodes = next.nodes.map((n, i) => ({ ...n, position: pos.get(n.id) ?? n.position ?? autoPosition(next.nodes.length + i) }));
  if (opts.keepWorkload) { next.workload = clone(cur.workload); next.constraints = clone(cur.constraints); }
  next.id = cur.id;
  next.name = cur.name;
  lastPushAt = 0; // always an undo step of its own, however soon after another edit
  setState((s) => ({ arch: next, overlay: null, fitNonce: s.fitNonce + 1 }));
}

const sizeOf = (n: ArchNode) => `${n.type} ${n.tier.instanceSize} ${n.tier.replicas}`;
/** Attach measurements to the design on the canvas, on top of any it already has. */
export function setObserved(from: string, parts: Observed) {
  setState((s) => ({ observed: { from: s.observed ? `${s.observed.from}, ${from}` : from, sizes: Object.fromEntries(s.arch.nodes.map((n) => [n.id, sizeOf(n)])), parts: mergeObserved(s.observed?.parts ?? {}, parts) } }));
}
function mergeObserved(a: Observed, b: Observed): Observed {
  const out = { ...a };
  for (const [id, p] of Object.entries(b)) out[id] = { ...out[id], ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) };
  return out;
}
/** The measurements that still hold: a part resized since then was measured at another size. */
export function currentObserved(arch: Architecture, o: AppState["observed"]): Observed {
  if (!o) return {};
  return Object.fromEntries(arch.nodes.filter((n) => o.parts[n.id]).map((n) => {
    const { cpu, memory, ...rest } = o.parts[n.id];
    return [n.id, sizeOf(n) === o.sizes[n.id] ? { cpu, memory, ...rest } : rest];
  }));
}
/** After changes made from a review, the measured load and capacity are part of the design. What is left is what the
 *  design cannot hold, such as whether a database is backed up. */
export function settleObserved() {
  setState((s) => ({ observed: s.observed && { ...s.observed, parts: Object.fromEntries(Object.entries(s.observed.parts).map(([id, { cpu: _c, memory: _m, rps: _r, latency: _l, ...rest }]) => [id, rest])) } }));
}

export function autoPosition(i: number) {
  return { x: 60 + (i % 4) * 250, y: 60 + Math.floor(i / 4) * 180 };
}

function uniqueNodeId(a: Architecture, prefix: string): string {
  const used = new Set(a.nodes.map((n) => n.id));
  for (let i = 1; ; i++) { const id = `${prefix}${i}`; if (!used.has(id)) return id; }
}

/** Where a part added by a click goes: to the right of the one selected, or of the last in line, so that parts added in
 *  the order of a request read from left to right. A long line goes on in a new row. */
const IN_A_ROW = 6;
function nextInLine(a: Architecture): { x: number; y: number } {
  const at = (n: ArchNode) => n.position ?? autoPosition(a.nodes.indexOf(n));
  const sel = state.selection, from = (sel?.kind === "node" ? a.nodes.find((n) => n.id === sel.id) : undefined) ?? a.nodes[a.nodes.length - 1];
  if (!from) return autoPosition(0);
  const left = Math.min(...a.nodes.map((n) => at(n).x)), { x, y } = at(from);
  return x + 250 - left < IN_A_ROW * 250 ? { x: x + 250, y } : { x: left, y: Math.max(...a.nodes.map((n) => at(n).y)) + 180 };
}

/** The type's name, with a number when a part has it already, so that two parts can be told apart. */
function freeLabel(a: Architecture, name: string): string {
  const used = new Set(a.nodes.map((n) => n.label));
  for (let i = 1; ; i++) { const x = i === 1 ? name : `${name} ${i}`; if (!used.has(x)) return x; }
}

export function addNode(typeId: string, position?: { x: number; y: number }) {
  const t = getType(typeId);
  if (!t) return;
  let newIdV = "";
  updateArch((a) => {
    const id = uniqueNodeId(a, t.idPrefix || typeId.replace(/[^a-z0-9]+/g, "_"));
    newIdV = id;
    const config: ArchNode["config"] = {};
    if (t.settings.hitRatio) config.cacheHitRatio = t.settings.hitRatio;
    if (t.settings.storageGb !== undefined) config.storageGb = t.settings.storageGb;
    a.nodes.push({ id, type: t.id, label: freeLabel(a, t.label), tier: { instanceSize: t.defaultTier, replicas: 1 }, config, position: position ?? freeSpot(a, nextInLine(a), true) });
  });
  // a part added by a click takes the next free grid place, which can be under the side panel: bring it into view
  setState((s) => ({ selection: { kind: "node", id: newIdV }, tab: "inspect", ...(position ? {} : { fitNonce: s.fitNonce + 1 }) }));
}

/** New edges carry everything once, as a direct call; one that leaves a queue is work done later. The id is from~to. */
export function addEdge(from: string, to: string): boolean {
  const a = state.arch;
  if (from === to || a.edges.some((e) => e.from === from && e.to === to)) return false;
  const e: ArchEdge = { id: edgeId({ from, to }), from, to, mode: getType(a.nodes.find((n) => n.id === from)?.type ?? "")?.trait === "buffer" ? "async" : "sync", traffic: "both", ratio: 1 };
  updateArch((x) => { x.edges.push(e); });
  setState({ selection: { kind: "edge", key: edgeId(e) }, tab: "inspect" });
  return true;
}

export function removeElements(nodeIds: string[], edgeKeys: string[]) {
  if (!nodeIds.length && !edgeKeys.length) return;
  const design = state.arch, only = nodeIds.length === 1 ? design.nodes.find((n) => n.id === nodeIds[0]) : undefined;
  const around = only ? joinAround(design, only.id) : null, name = (id: string) => design.nodes.find((n) => n.id === id)?.label ?? id;
  const links = around ? around.joined.slice(0, 2).map(([a, b]) => `${name(a)} to ${name(b)}`).join(" and ") + (around.joined.length > 2 ? ` and ${around.joined.length - 2} more` : "") : "";
  const type = only ? getType(only.type) : undefined;
  if (only && around && (type?.trait === "read_absorber" || type?.bypassable)) {
    // requests only pass through this part: without it they go straight on. Dropping them would make the design look
    // lighter and cheaper than it is
    setState({ arch: around.arch, selection: null, tab: "results" });
    toast(`Removed ${name(only.id)}, and connected ${links}, so that its traffic still arrives.`, "info", [{ label: "Undo", run: undo }]);
    return;
  }
  const ns = new Set(nodeIds), es = new Set(edgeKeys);
  updateArch((a) => {
    a.nodes = a.nodes.filter((n) => !ns.has(n.id));
    a.edges = a.edges.filter((e) => !es.has(edgeId(e)) && !ns.has(e.from) && !ns.has(e.to));
    for (const n of a.nodes) if (n.config.fronts && ns.has(n.config.fronts)) delete n.config.fronts;
  });
  setState((s) => {
    const sel = s.selection;
    const gone = sel && ((sel.kind === "node" && ns.has(sel.id)) || (sel.kind === "edge" && es.has(sel.key)));
    return gone ? { selection: null, ...(s.tab === "inspect" ? { tab: "results" as const } : {}) } : {};
  });
  // a part that nothing leads to any more counts as a second way in: said at once, and in the Summary while it lasts
  const stray = strayEntries(state.arch).filter((n) => !strayEntries(design).some((x) => x.id === n.id));
  if (stray.length && !(only && around)) toast(`Nothing leads to ${stray.map((n) => n.label || n.id).join(" and ")} any more, so requests are taken to start there too. Connect ${stray.length > 1 ? "them" : "it"}, or remove ${stray.length > 1 ? "them" : "it"} as well.`, "info", [{ label: "Undo", run: undo }]);
  if (only && around) {
    const plain = state.arch;
    toast(`Removed ${name(only.id)}. Its outgoing traffic no longer arrives${stray.length ? `, and requests are taken to start at ${stray.map((n) => n.label || n.id).join(" and ")} too, as nothing leads there` : ""}.`, "info", [
      { label: `Connect ${links}`, run: () => { if (state.arch === plain) setState({ arch: around.arch, toast: null }); else toast("The design has changed since. Draw the connection from the right edge of a component."); } },
      { label: "Undo", run: undo },
    ]);
  }
}

export function select(sel: Selection) {
  if (!sel) { setState({ selection: null }); return; }
  const tab = getState().tab;
  setState({ selection: sel, panelOpen: true, tab: tab === "ai" ? tab : "inspect" });
}

/** Select a part named in a panel, and bring it into view on the canvas. */
export function reveal(id: string) {
  select({ kind: "node", id });
  setState((s) => ({ focus: { id, n: (s.focus?.n ?? 0) + 1 } }));
}

/** A blank design: light traffic, and no limits until the user sets some. */
export function emptyDesign(): Architecture {
  return { ...EXAMPLES[0].build(), id: newId("design"), name: "Untitled design", nodes: [], edges: [], lineItems: [], workload: { rps: 100, readRatio: 0.8, avgPayloadKB: 2 }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null } };
}

/** Open "Traffic growth" and run it at k × normal traffic. */
export function trySurge(k: number) {
  setState({ panelOpen: true, tab: "scenarios", whatIf: "surge", surgeAsk: k });
}

export function showWhy(pv: PValue | null) {
  setState({ why: pv });
}

export function openAiRun(id: string | null) {
  setState({ aiRun: id });
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, tone: "info" | "error" = "info", actions?: { label: string; run: () => void }[]) {
  setState({ toast: { text, tone, actions } });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), actions ? 12_000 : 4500);
}

export function addSnapshot(name: string, a: Architecture, team = teamDesign): Snapshot {
  const snap: Snapshot = { id: newId("snap"), name, arch: clone(a), at: new Date().toISOString(), ...(team ? { team } : {}) };
  const all = [...state.snapshots, snap], snapshots = all.slice(-MAX_SNAPSHOTS);
  keep(LS_SNAPSHOTS, JSON.stringify([...snapshots, ...unreadSnapshots]));
  setState({ snapshots });
  if (all.length > MAX_SNAPSHOTS) setTimeout(() => toast(`Only ${MAX_SNAPSHOTS} versions are kept, so the oldest, “${all[0].name}”, was removed.`), 0);
  return snap;
}

/** At sign-out: the team's designs leave this browser, and the person's own stay. */
export function clearTeamWork() {
  // the versions as they are stored now, which another tab may have changed a moment ago
  if (!failed.has(LS_SNAPSHOTS) && safeLS()) { unreadSnapshots.length = 0; setState({ snapshots: loadSnapshots() }); }
  if (teamDesign) loadArch(EXAMPLES[0].build(), { fit: true });
  for (const d of state.designs.filter((x) => x.team)) forgetDesign(d.id);
  // also those that only a newer version can read
  const ls = safeLS(), isTeams = (x: unknown) => plainObject(x).team === true;
  for (const key of Array.from({ length: ls?.length ?? 0 }, (_, i) => ls!.key(i)!)) if (key.startsWith(DESIGN_KEY)) try { if (isTeams(JSON.parse(ls!.getItem(key)!))) ls!.removeItem(key); } catch { /* not a record */ }
  unreadSnapshots.splice(0, unreadSnapshots.length, ...unreadSnapshots.filter((x) => !isTeams(x)));
  ls?.removeItem(LS_PASS);
  seenPass = "-";
  teamOf.clear();
  const snapshots = state.snapshots.filter((s) => !s.team);
  keep(LS_SNAPSHOTS, JSON.stringify([...snapshots, ...unreadSnapshots]));
  // undo does not lead back to them either
  past = []; future = [];
  setState({ snapshots, compareRefs: ["current"], history: { past: 0, future: 0 } });
  // now, not after the usual delay: the page is about to be loaded again
  persist();
}

// ---------- backup: designs live only in this browser ----------
const LS_BACKUP = "systemcraft.backupAt";

/** The design on the canvas, My designs and every saved version, as one file. */
export function backupFile(): string {
  flush();
  return JSON.stringify({ systemcraftBackup: 1, takenOn: new Date().toISOString(), current: stamped(state.arch), ...(teamDesign ? { currentTeam: true } : {}), designs: state.designs.map((d) => ({ ...d, arch: stamped(d.arch) })), saved: [...state.snapshots.map((s) => ({ ...s, arch: stamped(s.arch) })), ...unreadSnapshots] }, null, 2);
}
export function downloadBackup() {
  download(`systemcraft-designs-${new Date().toISOString().slice(0, 10)}.json`, backupFile());
  try { safeLS()?.setItem(LS_BACKUP, new Date().toISOString()); } catch { /* only the reminder is lost */ }
}
/** When the designs were last downloaded, for the reminder; null = never. */
export function lastBackup(): Date | null {
  const t = Date.parse(safeLS()?.getItem(LS_BACKUP) ?? "");
  return Number.isFinite(t) ? new Date(t) : null;
}

/** There is work that no download holds. */
export function needsBackup(s: AppState): boolean {
  const last = lastBackup()?.toISOString() ?? "";
  return s.designs.some((d) => d.at > last) || s.snapshots.some((x) => x.at > last);
}

export const isBackup = (raw: unknown): boolean => !!raw && typeof raw === "object" && "systemcraftBackup" in raw;

/** Adds the designs of a backup to My designs, and its versions to the saved versions. Nothing here is replaced or removed. */
export function restoreBackup(raw: unknown): { added: number; had: number; unreadable: number; noRoom: number } {
  const o = plainObject(raw), out = { added: 0, had: 0, unreadable: 0, noRoom: 0 };
  if (o.systemcraftBackup !== 1) throw new Error("this backup was made by a newer version of SystemCraft. Reload the page to get the newest one.");
  flush();
  const when = str(o.takenOn, "").slice(0, 10), rows = (v: unknown) => (Array.isArray(v) ? v : []).map(plainObject);
  const date = (v: unknown) => (Number.isFinite(Date.parse(str(v, ""))) ? str(v, "") : new Date().toISOString());
  const full = () => new Error(`this browser has no room for ${out.added ? "all of them. Those that fitted are here" : "them, or its storage is turned off"}`);
  const read = (x: Record<string, unknown>, here: Set<string>): Architecture | null => {
    let arch: Architecture;
    try { arch = normalizeArch(x.arch); } catch { out.unreadable++; return null; }
    const key = contentKey(arch);
    if (here.has(key)) { out.had++; return null; }
    here.add(key);
    return arch;
  };
  const listed = rows(o.designs), mine = new Set(state.designs.map((d) => contentKey(d.arch)));
  // the design that was open is in the list too, unless it was an example or the backup is an old one
  const keyOf = (x: unknown) => { try { return contentKey(normalizeArch(x)); } catch { return null; } }, current = keyOf(o.current);
  const open = o.current && !(current && (EXAMPLE_KEYS().includes(current) || listed.some((d) => keyOf(d.arch) === current)));
  for (const x of [...listed, ...(open ? [{ arch: o.current, at: o.takenOn, team: o.currentTeam }] : [])] as Record<string, unknown>[]) {
    const arch = read(x, mine);
    if (!arch) continue;
    const id = str(x.id, ""), taken = !id || state.designs.some((d) => d.id === id) || !!safeLS()?.getItem(DESIGN_KEY + id);
    // the same design, changed since the backup: both stay, and can be told apart
    if (id && taken) {
      arch.name = `${arch.name || "Untitled design"} (backup${when && ` of ${when}`})`;
      if (mine.has(contentKey(arch))) { out.had++; continue; } // from restoring the same backup before
    }
    const d = { id: taken ? newId("d") : id, arch, at: date(x.at), ...(x.team === true ? { team: true } : {}) };
    if (!putDesign(d)) { forgetDesign(d.id); throw full(); }
    // the same design is on the canvas, from a link: from now on it is this one
    if (!state.mine && contentKey(state.arch) === contentKey(arch)) { teamDesign = !!d.team; setState({ mine: d.id }); }
    out.added++;
  }
  const versions = new Set(state.snapshots.map((s) => contentKey(s.arch))), add: Snapshot[] = [];
  for (const x of rows(o.saved)) {
    const arch = read(x, versions);
    if (!arch) continue;
    if (state.snapshots.length + add.length >= MAX_SNAPSHOTS) { out.noRoom++; continue; }
    out.added++;
    add.push({ id: newId("snap"), name: str(x.name, "Restored design"), at: date(x.at), arch, ...(x.team === true ? { team: true } : {}) });
  }
  if (add.length) {
    const snapshots = [...state.snapshots, ...add];
    if (!keep(LS_SNAPSHOTS, JSON.stringify([...snapshots, ...unreadSnapshots]))) { out.added -= add.length; throw full(); }
    setState({ snapshots });
  }
  return out;
}

export function removeSnapshot(id: string) {
  const snapshots = state.snapshots.filter((s) => s.id !== id);
  keep(LS_SNAPSHOTS, JSON.stringify([...snapshots, ...unreadSnapshots]));
  retryFailed(); // there is more room now
  setState((s) => {
    const refs = s.compareRefs.filter((r) => r !== id);
    return { snapshots, compareRefs: refs.length ? refs : ["current"] };
  });
}

/** Designs available to the comparison view: current, My designs, saved versions and examples. */
export function designOptions(s: AppState): { ref: string; name: string; arch: Architecture }[] {
  return [
    { ref: "current", name: `Current design${s.arch.name ? ` (${s.arch.name})` : ""}`, arch: s.arch },
    ...s.designs.filter((d) => d.id !== s.mine).map((d) => ({ ref: `design:${d.id}`, name: d.arch.name || "Untitled design", arch: d.arch })),
    ...s.snapshots.map((x) => ({ ref: x.id, name: `Saved: ${x.name}`, arch: x.arch })),
    ...EXAMPLES.map((x) => ({ ref: `example:${x.id}`, name: `Example: ${x.label}`, arch: x.build() })),
  ];
}

/** Keep a scenario's design as a version, and open it beside the current design on the Compare page. */
export function sendToCompare(name: string, a: Architecture, team?: boolean) {
  // pressing Compare again replaces the column of the same name instead of adding a second one
  const old = state.snapshots.find((s) => s.name === name);
  if (old) removeSnapshot(old.id);
  const snap = addSnapshot(name, a, team);
  setState((s) => ({ compareRefs: [...(s.compareRefs.length ? s.compareRefs : ["current"]), snap.id] }));
  go("compare");
  toast(`Kept as “${name}” under Saved versions, so that it can be compared.`);
}

/** Asks the browser not to clear this site's storage by itself when space is short. Asked when someone saves a version,
 *  because some browsers show a question. */
export function keepLasting() {
  void navigator.storage?.persisted?.().then((yes) => (yes ? true : navigator.storage.persist())).catch(() => false);
}
