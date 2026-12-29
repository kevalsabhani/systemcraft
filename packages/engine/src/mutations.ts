// Mutations: pure edits of a design. Each either applies whole or is refused with a reason.
// They check structure only; a design with no entry point or a cycle is normal while it is being built.
import type { Architecture, ArchNode, ArchEdge, Mutation, NodeConfig, Traffic } from "@systemcraft/shared";
import { getType, getPrice, insertType, PRODUCTION_TYPES, SHARES_WORK, WORKLOAD_DEFAULTS } from "@systemcraft/knowledge";
import { resolveTier, tierName, MAX_PEAK_MULTIPLIER } from "./model";
import { sha256Hex, cmpStr, edgeId } from "./util";

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T;
}

export type ApplyResult = { ok: true; arch: Architecture; created?: string } | { ok: false; reason: string };

const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
/** the figures inside the settings that have several; the units a part is billed by are named in the registry */
const FIGURES: Record<"units" | "work" | "observedLatency", Record<string, string>> = {
  units: {},
  work: { reads: "indexed reads per request", writes: "writes per request", cpuMs: "CPU milliseconds per request" },
  observedLatency: { kneePct: "the measured load where latency doubles (%)", p95: "the measured p95 (× the mean)", p99: "the measured p99 (× the mean)" },
};
const unitLabel = (type: string | undefined, key: string) => [...(getType(type ?? "")?.pricing ?? []), ...(PRODUCTION_TYPES[type ?? ""]?.repriced?.pricing ?? [])].flatMap((r) => ("setting" in r ? [r.setting] : [])).find((s) => s.key === key)?.label;
const fmtVal = (v: unknown) => (v === null ? "null" : String(v));

/** Stable mutation ID, e.g. set_tier:db1:sql_medium, insert_queue:api1~db1, swap_type:db1:nosql_db. */
export function mutationId(m: Mutation): string {
  switch (m.kind) {
    case "set_tier": return `set_tier:${m.node}:${tierName(resolveTier(m.tier))}`;
    case "set_replicas": return `set_replicas:${m.node}:${m.replicas}`;
    case "set_setting": return `set_setting:${m.node}:${String(m.key)}:${fmtVal(m.value)}`;
    case "set_figure": return `set_figure:${m.node}:${m.key}:${m.field}:${fmtVal(m.value)}`;
    case "set_edge": return `set_edge:${m.edge}:${[m.mode, m.traffic, m.ratio].filter((x) => x !== undefined).join(",")}`;
    case "add_node": return `add_node:${m.node.id}`;
    case "remove_node": return `remove_node:${m.node}`;
    case "add_edge": return `add_edge:${edgeId(m.edge)}`;
    case "remove_edge": return `remove_edge:${m.edge}`;
    case "insert_cache": return `insert_cache:${m.before}`;
    case "insert_queue": return `insert_queue:${m.edge}`;
    case "swap_type": return `swap_type:${m.node}:${m.toType}`;
    case "bypass_node": return `bypass_node:${m.node}`;
    case "set_workload": return `set_workload:${String(m.key)}:${fmtVal(m.value)}`;
  }
}

/** The change in plain words (used for {{m1}} tokens and the ledger). */
export function describeMutation(m: Mutation, arch?: Architecture): string {
  const lbl = (id: string) => arch?.nodes.find((n) => n.id === id)?.label || id;
  switch (m.kind) {
    case "set_tier": return `Change ${lbl(m.node)} to the ${tierName(resolveTier(m.tier))} tier`;
    case "set_replicas": return `Run ${lbl(m.node)} on ${m.replicas} replica${m.replicas === 1 ? "" : "s"}`;
    case "set_setting": return `Set ${String(m.key)} of ${lbl(m.node)} to ${fmtVal(m.value)}`;
    case "set_figure": {
      const what = FIGURES[m.key][m.field] ?? unitLabel(arch?.nodes.find((n) => n.id === m.node)?.type, m.field) ?? m.field;
      return m.value === null ? `Clear ${what} of ${lbl(m.node)}` : `Set ${what} of ${lbl(m.node)} to ${m.value}`;
    }
    case "set_edge": return `Change connection ${m.edge}`;
    case "add_node": return `Add ${m.node.label || m.node.id}`;
    case "remove_node": return `Remove ${lbl(m.node)}`;
    case "add_edge": return `Connect ${lbl(m.edge.from)} to ${lbl(m.edge.to)}`;
    case "remove_edge": return `Remove connection ${m.edge}`;
    case "insert_cache": return `Add an in-memory cache in front of ${lbl(m.before)}`;
    case "insert_queue": { const [u, v] = m.edge.split("~"); return `Send the writes from ${lbl(u)} to ${lbl(v)} through a queue`; }
    case "swap_type": return `Swap ${lbl(m.node)} to ${getType(m.toType)?.label ?? m.toType}`;
    case "bypass_node": return `Remove ${lbl(m.node)} and connect its neighbours directly`;
    case "set_workload": return `Set ${String(m.key)} to ${fmtVal(m.value)}`;
  }
}

/** A value inside a mutation ID: null, true, false and numbers are typed; anything else stays a string. */
function parseValue(v: string): string | number | boolean | null {
  if (v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  return v.trim() !== "" && !isNaN(Number(v)) ? Number(v) : v;
}

/** Parse a mutation ID back into a mutation (structural and sizing kinds). */
export function parseMutationId(id: string): Mutation | null {
  const [kind, a, b, c] = id.split(":");
  switch (kind) {
    case "set_tier": return a && b ? { kind, node: a, tier: b } : null;
    case "set_replicas": return a && b ? { kind, node: a, replicas: Number(b) } : null;
    case "insert_cache": return a ? { kind, before: a } : null;
    case "insert_queue": return a ? { kind, edge: a } : null;
    case "swap_type": return a && b ? { kind, node: a, toType: b } : null;
    case "bypass_node": return a ? { kind, node: a } : null;
    case "remove_node": return a ? { kind, node: a } : null;
    case "remove_edge": return a ? { kind, edge: a } : null;
    case "set_workload": return a && b !== undefined ? { kind, key: a as never, value: parseValue(b) as never } : null;
    case "set_setting": return a && b && c !== undefined ? { kind, node: a, key: b as keyof NodeConfig, value: parseValue(c) as never } : null;
    default: return null;
  }
}

const eid = (e: ArchEdge) => edgeId(e);
const trafficOf = (e: ArchEdge): Traffic => e.traffic ?? (e.ops === "read" ? "read" : e.ops === "write" ? "write" : "both");
const carriesReads = (e: ArchEdge) => trafficOf(e) !== "write";
const carriesWrites = (e: ArchEdge) => trafficOf(e) !== "read";
const traitOf = (arch: Architecture, id: string) => getType(arch.nodes.find((n) => n.id === id)?.type ?? "")?.trait;

/** A place between two parts for a new one: the parts from the second one on move right until a card fits between. */
function between(arch: Architecture, a: { x: number; y: number } | undefined, b: { x: number; y: number } | undefined, up = 110): { x: number; y: number } | undefined {
  if (!a || !b) return undefined;
  const GAP = 520, short = b.x > a.x ? GAP - (b.x - a.x) : 0, from = b.x;
  if (short > 0) for (const n of arch.nodes) if (n.position && n.position.x >= from) n.position = { ...n.position, x: n.position.x + short };
  const to = short > 0 ? { x: b.x + short, y: b.y } : b;
  return freeSpot(arch, { x: (a.x + to.x) / 2, y: (a.y + to.y) / 2 - up });
}

/** The free place nearest to `at` for a new part, so that it never lands on top of another one. */
/** A design without one of its parts, with the parts on either side of it connected, so that the traffic that went through
 *  it still arrives. Null when it had nothing on one of its sides, or when they are connected for that traffic already. */
export function joinAround(arch: Architecture, id: string): { arch: Architecture; joined: [string, string][] } | null {
  const by = applyMutation(arch, { kind: "bypass_node", node: id });
  const had = new Set(arch.edges.map((e) => `${e.from}~${e.to}~${trafficOf(e)}`));
  const added = (a: Architecture) => a.edges.filter((e) => !had.has(`${e.from}~${e.to}~${trafficOf(e)}`)).map((e): [string, string] => [e.from, e.to]);
  if (by.ok) { const joined = added(by.arch); return joined.length ? { arch: by.arch, joined } : null; }
  const out = clone(arch), ins = out.edges.filter((e) => e.to === id), outs = out.edges.filter((e) => e.from === id);
  out.nodes = out.nodes.filter((n) => n.id !== id);
  out.edges = out.edges.filter((e) => e.from !== id && e.to !== id);
  for (const n of out.nodes) if (n.config?.fronts === id) delete n.config.fronts;
  for (const a of ins) for (const b of outs) {
    const ta = trafficOf(a), tb = trafficOf(b), t: Traffic | null = ta === "both" ? tb : tb === "both" || ta === tb ? ta : null;
    if (!t || a.from === b.to) continue;
    const direct = out.edges.find((e) => e.from === a.from && e.to === b.to);
    if (direct) { if (trafficOf(direct) !== t) direct.traffic = "both"; continue; }
    const queued = b.mode === "async" && getType(out.nodes.find((n) => n.id === a.from)?.type ?? "")?.trait === "buffer";
    out.edges.push({ from: a.from, to: b.to, mode: queued ? "async" : "sync", traffic: t, ratio: (a.ratio ?? 1) * (b.ratio ?? 1) });
  }
  normaliseEdges(out);
  const joined = added(out);
  return joined.length ? { arch: out, joined } : null;
}

export function freeSpot(arch: Architecture, at: { x: number; y: number }, offLines = false): { x: number; y: number } {
  const DX = 240, DY = 140; // a card is about 210 × 100
  const taken = arch.nodes.flatMap((n) => (n.position ? [n.position] : []));
  const free = (p: { x: number; y: number }) => taken.every((t) => Math.abs(t.x - p.x) >= DX - 10 || Math.abs(t.y - p.y) >= DY - 10);
  // a card on top of a connection looks connected to it
  const where = new Map(arch.nodes.map((n) => [n.id, n.position])), lines = offLines ? arch.edges.flatMap((e) => { const a = where.get(e.from), b = where.get(e.to); return a && b ? [[a, b] as const] : []; }) : [];
  const clear = (p: { x: number; y: number }) => lines.every(([a, b]) => Array.from({ length: 21 }, (_, i) => i / 20).every((t) => Math.abs(a.x + (b.x - a.x) * t - p.x) >= 120 || Math.abs(a.y + (b.y - a.y) * t - p.y) >= 60));
  for (let ring = 0; ring < 30; ring++) {
    const tries: { x: number; y: number; d: number }[] = [];
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++)
      if (Math.max(Math.abs(i), Math.abs(j)) === ring) tries.push({ x: at.x + (i * DX) / 2, y: at.y + (j * DY) / 2, d: Math.abs(i) * DX + Math.abs(j) * DY + (j < 0 ? 1 : 0) });
    const hit = tries.sort((a, b) => a.d - b.d || a.x - b.x || a.y - b.y).find((p) => free(p) && clear(p));
    if (hit) return { x: Math.round(hit.x), y: Math.round(hit.y) };
  }
  return at;
}

function freeId(arch: Architecture, prefix: string, hash: string): string {
  for (const len of [8, 12, 16]) {
    const id = prefix + hash.slice(0, len);
    if (!arch.nodes.some((n) => n.id === id)) return id;
  }
  return prefix + hash;
}

function normaliseEdges(arch: Architecture) {
  // give every edge its current form (traffic, ratio, id = from~to)
  arch.edges = arch.edges.map((e) => ({ ...e, id: eid(e), traffic: trafficOf(e), ratio: e.ratio ?? (e.callsPerRequest ?? 1) }));
}

export const applyMutation = (base: Architecture, m: Mutation): ApplyResult => change(clone(base), m);

/** Makes the change on the design it is given, which must be a copy. */
function change(arch: Architecture, m: Mutation): ApplyResult {
  normaliseEdges(arch);
  const node = (id: string) => arch.nodes.find((n) => n.id === id);
  const edge = (id: string) => arch.edges.find((e) => eid(e) === id);
  const refuse = (reason: string): ApplyResult => ({ ok: false, reason });
  switch (m.kind) {
    case "set_tier": {
      const n = node(m.node); if (!n) return refuse(`No component ${m.node}.`);
      const t = getType(n.type)!; const tier = resolveTier(m.tier);
      if (!t.tiers.includes(tier)) return refuse(`${m.tier} is not a tier of ${t.label}.`);
      n.tier = { ...n.tier, instanceSize: tier };
      return { ok: true, arch };
    }
    case "set_replicas": {
      const n = node(m.node); if (!n) return refuse(`No component ${m.node}.`);
      const t = getType(n.type)!;
      if (!Number.isInteger(m.replicas) || m.replicas < 1 || m.replicas > t.maxReplicas) return refuse(`Replicas must be from 1 to ${t.maxReplicas} for ${t.label}.`);
      n.tier = { ...n.tier, replicas: m.replicas };
      if (n.config.readReplicas) delete n.config.readReplicas;
      return { ok: true, arch };
    }
    case "set_figure": {
      const n = node(m.node); if (!n) return refuse(`No component ${m.node}.`);
      if (m.value !== null && (!Number.isFinite(m.value) || m.value < 0)) return refuse("The value must be zero or more.");
      const { [m.field]: _, ...rest } = (n.config[m.key] ?? {}) as Record<string, number>;
      const next = m.value === null ? rest : { ...rest, [m.field]: m.value };
      if (Object.keys(next).length) (n.config as Record<string, unknown>)[m.key] = next; else delete n.config[m.key];
      return { ok: true, arch };
    }
    case "set_setting": {
      const n = node(m.node); if (!n) return refuse(`No component ${m.node}.`);
      const v = m.value;
      if (m.key === "cacheHitRatio" && (typeof v !== "number" || v < 0 || v > 1)) return refuse("Hit ratio must be from 0 to 1.");
      if (m.key === "storageGb" && (typeof v !== "number" || v < 0 || v > 1_000_000)) return refuse("storageGb must be from 0 to 1,000,000.");
      (n.config as Record<string, unknown>)[m.key] = v;
      return { ok: true, arch };
    }
    case "set_edge": {
      const e = edge(m.edge); if (!e) return refuse(`No connection ${m.edge}.`);
      if (m.mode) e.mode = m.mode;
      if (m.traffic) e.traffic = m.traffic;
      if (m.ratio !== undefined) { if (m.ratio < 0 || m.ratio > 1000) return refuse("Ratio must be from 0 to 1,000."); e.ratio = m.ratio; }
      return { ok: true, arch };
    }
    case "add_node": {
      if (!ID_RE.test(m.node.id) || node(m.node.id)) return refuse(`Node id ${m.node.id} is taken or not valid.`);
      const t = getType(m.node.type); if (!t) return refuse(`Unknown type ${m.node.type}.`);
      if (!t.tiers.includes(resolveTier(m.node.tier.instanceSize))) return refuse(`Unknown tier ${m.node.tier.instanceSize}.`);
      if (arch.nodes.length >= 200) return refuse("The design is at its limit of 200 components.");
      arch.nodes.push(clone(m.node));
      return { ok: true, arch, created: m.node.id };
    }
    case "remove_node": {
      if (!node(m.node)) return refuse(`No component ${m.node}.`);
      arch.nodes = arch.nodes.filter((n) => n.id !== m.node);
      arch.edges = arch.edges.filter((e) => e.from !== m.node && e.to !== m.node);
      return { ok: true, arch };
    }
    case "add_edge": {
      const id = eid(m.edge);
      if (!node(m.edge.from) || !node(m.edge.to)) return refuse("Both ends must exist.");
      if (edge(id)) return refuse(`Edge ${id} already exists.`);
      if (arch.edges.length >= 400) return refuse("The design is at its limit of 400 connections.");
      arch.edges.push({ ...m.edge, id, traffic: m.edge.traffic ?? "both", ratio: m.edge.ratio ?? 1 });
      return { ok: true, arch };
    }
    case "remove_edge": {
      if (!edge(m.edge)) return refuse(`No connection ${m.edge}.`);
      arch.edges = arch.edges.filter((e) => eid(e) !== m.edge);
      return { ok: true, arch };
    }
    case "swap_type": {
      const n = node(m.node); if (!n) return refuse(`No component ${m.node}.`);
      const from = getType(n.type)!; const to = getType(m.toType);
      if (!to || !from.swapTargets.includes(to.id)) return refuse(`${from.label} cannot be swapped to ${m.toType}.`);
      const cfg: NodeConfig = {};
      if (to.settings.storageGb !== undefined && n.config.storageGb !== undefined) cfg.storageGb = n.config.storageGb;
      if (to.settings.hitRatio !== undefined && n.config.cacheHitRatio !== undefined) cfg.cacheHitRatio = n.config.cacheHitRatio;
      // a part named after its kind ("Relational Database (db)") is renamed with it; a name of its own is kept
      if (n.label?.includes(from.label)) n.label = n.label.replace(from.label, to.label);
      n.type = to.id;
      n.tier = { instanceSize: to.tiers[0], replicas: 1 };
      n.config = cfg;
      return { ok: true, arch };
    }
    case "insert_cache": {
      const v = node(m.before); if (!v) return refuse(`No component ${m.before}.`);
      if (traitOf(arch, v.id) !== "sink") return refuse(`${v.id} is not a data store.`);
      const into = arch.edges.filter((e) => e.to === v.id);
      if (!into.some((e) => e.mode === "sync" && carriesReads(e))) return refuse(`${v.id} receives no reads over a sync edge.`);
      if (into.some((e) => carriesReads(e) && traitOf(arch, e.from) === "read_absorber")) return refuse(`${v.id} already has a cache in front of it.`);
      const cid = freeId(arch, "c_", sha256Hex(v.id));
      const ct = insertType("cache");
      const firstRead = into.filter(carriesReads).sort((a, b) => cmpStr(eid(a), eid(b)))[0];
      const sp = node(firstRead.from)?.position, vp = v.position;
      arch.nodes.push({ id: cid, type: ct.id, label: "Cache (assumed hit ratio)", tier: { instanceSize: ct.tiers[0], replicas: 1 }, config: { cacheHitRatio: ct.settings.hitRatio ?? 0.8 },
        position: between(arch, sp, vp) });
      const added: ArchEdge[] = [];
      for (const e of into) {
        const t = trafficOf(e);
        if (t === "read") e.to = cid;
        else if (t === "both") { e.traffic = "write"; added.push({ from: e.from, to: cid, mode: e.mode, traffic: "read", ratio: e.ratio ?? 1 }); }
      }
      for (const a of added) if (!arch.edges.some((x) => x.from === a.from && x.to === a.to)) arch.edges.push(a);
      arch.edges.push({ from: cid, to: v.id, mode: "sync", traffic: "read", ratio: 1 });
      normaliseEdges(arch);
      return { ok: true, arch, created: cid };
    }
    case "insert_queue": {
      const e = edge(m.edge); if (!e) return refuse(`No connection ${m.edge}.`);
      if (e.mode !== "sync") return refuse("Only a direct connection can take a queue.");
      if (!carriesWrites(e)) return refuse("Only a connection that carries writes can take a queue: a read needs its answer.");
      if (traitOf(arch, e.from) === "buffer" || traitOf(arch, e.to) === "buffer") return refuse("Neither end may already be a queue.");
      const u = e.from, v = e.to;
      const qid = freeId(arch, "q_", sha256Hex(`${u.length}:${u}:${v}`));
      const qt = insertType("queue");
      const up = node(u)?.position, vp = node(v)?.position;
      arch.nodes.push({ id: qid, type: qt.id, label: "Queue", tier: { instanceSize: qt.tiers[0], replicas: 1 }, config: {}, position: up && vp ? freeSpot(arch, { x: (up.x + vp.x) / 2, y: (up.y + vp.y) / 2 }) : undefined });
      const ratio = e.ratio ?? 1;
      if (trafficOf(e) === "write") arch.edges = arch.edges.filter((x) => x !== e);
      else e.traffic = "read";
      arch.edges.push({ from: u, to: qid, mode: "sync", traffic: "write", ratio });
      arch.edges.push({ from: qid, to: v, mode: "async", traffic: "write", ratio: 1 });
      normaliseEdges(arch);
      return { ok: true, arch, created: qid };
    }
    case "bypass_node": {
      const x = node(m.node); if (!x) return refuse(`No component ${m.node}.`);
      if (!getType(x.type)!.bypassable && getType(x.type)!.trait !== "read_absorber") return refuse(`${getType(x.type)!.label} cannot be bypassed.`);
      const ins = arch.edges.filter((e) => e.to === x.id), outs = arch.edges.filter((e) => e.from === x.id);
      // a cache drawn beside the store it answers for: its callers read that store already
      if (ins.length && !outs.length && getType(x.type)!.trait === "read_absorber" && x.config?.fronts && ins.every((a) => arch.edges.some((e) => e.from === a.from && e.to === x.config!.fronts))) {
        arch.nodes = arch.nodes.filter((n) => n.id !== x.id);
        arch.edges = arch.edges.filter((e) => e.to !== x.id);
        return { ok: true, arch };
      }
      if (!ins.length || !outs.length) return refuse("A bypassed component needs an incoming and an outgoing connection.");
      const newEdges: ArchEdge[] = [];
      for (const a of ins) for (const b of outs) {
        const ta = trafficOf(a), tb = trafficOf(b);
        const t: Traffic | null = ta === "both" ? tb : tb === "both" ? ta : ta === tb ? ta : null;
        if (!t) continue;
        if (a.from === b.to) return refuse("The bypass would connect a component to itself.");
        const mode = a.mode === "async" || b.mode === "async" ? "async" : "sync", ratio = (a.ratio ?? 1) * (b.ratio ?? 1);
        // a cache beside a write path: the reads it answered join the direct connection
        const direct = arch.edges.find((e) => e.from === a.from && e.to === b.to) ?? newEdges.find((e) => e.from === a.from && e.to === b.to);
        if (direct) {
          const has = trafficOf(direct);
          if (has === "both" || t === "both" || has === t || direct.mode !== mode || Math.abs((direct.ratio ?? 1) - ratio) > 1e-9) return refuse(`${a.from} already calls ${b.to} directly, in a way that cannot take over this traffic.`);
          direct.traffic = "both";
          continue;
        }
        newEdges.push({ from: a.from, to: b.to, mode, traffic: t, ratio });
      }
      for (const b of outs) if (!newEdges.some((e) => e.to === b.to) && !arch.edges.some((e) => e.to === b.to && e.from !== x.id)) return refuse(`${b.to} would be left with no incoming edge.`);
      arch.nodes = arch.nodes.filter((n) => n.id !== x.id);
      arch.edges = arch.edges.filter((e) => e.from !== x.id && e.to !== x.id).concat(newEdges);
      normaliseEdges(arch);
      return { ok: true, arch };
    }
    case "set_workload": {
      const k = m.key as string;
      const v = m.value;
      if (k === "budgetMonthlyUSD" || k === "maxLatencyMs" || k === "maxUtilisation" || k === "requireN1" || k === "latencyStat") {
        if ((k === "budgetMonthlyUSD" || k === "maxLatencyMs") && v !== null && (typeof v !== "number" || v < 0)) return refuse(`${k} must be a number or null.`);
        (arch.constraints as unknown as Record<string, unknown>)[k] = v;
      } else {
        if (!(k in WORKLOAD_DEFAULTS) && k !== "peakHoursPerDay" && k !== "logKbPerRequest") return refuse(`Unknown workload field ${k}.`);
        if (k === "peakMultiplier" && (typeof v !== "number" || v < 1 || v > MAX_PEAK_MULTIPLIER)) return refuse(`peakMultiplier must be from 1 to ${MAX_PEAK_MULTIPLIER}.`);
        (arch.workload as unknown as Record<string, unknown>)[k] = v;
      }
      return { ok: true, arch };
    }
  }
}

export function applyAll(base: Architecture, ms: Mutation[]): ApplyResult {
  // one copy for the whole list: a large design is sized with a change or two for each of its parts
  let cur = ms.length ? clone(base) : base;
  let created: string | undefined;
  for (const m of ms) {
    const r = change(cur, m);
    if (!r.ok) return { ok: false, reason: `${mutationId(m)}: ${r.reason}` };
    cur = r.arch;
    created = r.created ?? created;
  }
  return { ok: true, arch: cur, created };
}

/** Taking a cache out again. Kept apart from listMutations: a search tries it at the end, on the design it settled on. */
export function listCacheRemovals(arch: Architecture): Mutation[] {
  return arch.nodes.filter((n) => getType(n.type)?.trait === "read_absorber").map((n): Mutation => ({ kind: "bypass_node", node: n.id })).filter((m) => applyMutation(arch, m).ok);
}

/** A change that leaves a load balancer writing to a queue. It is a legal drawing, but a load balancer can only pass a
 *  request on to a service, so no search or answer proposes it. */
export function balancerFeedsQueue(arch: Architecture, m: Mutation): boolean {
  const splits = (type: string | undefined) => { const t = getType(type ?? ""); return !!t && SHARES_WORK.has(t.id) && t.trait !== "buffer"; };
  if (m.kind === "insert_queue") return splits(arch.nodes.find((n) => n.id === m.edge.split("~")[0])?.type);
  return m.kind === "swap_type" && splits(m.toType) && arch.edges.some((e) => e.from === m.node && traitOf(arch, e.to) === "buffer");
}

/** Every structural mutation legal on the design, sorted by mutation ID. */
export function listMutations(arch: Architecture): Mutation[] {
  const out: Mutation[] = [];
  for (const n of arch.nodes) {
    const t = getType(n.type);
    if (!t) continue;
    for (const to of t.swapTargets) out.push({ kind: "swap_type", node: n.id, toType: to });
    if (t.trait === "sink") out.push({ kind: "insert_cache", before: n.id });
    if (t.bypassable) out.push({ kind: "bypass_node", node: n.id });
  }
  for (const e of arch.edges) out.push({ kind: "insert_queue", edge: eid(e) });
  return out.filter((m) => applyMutation(arch, m).ok).sort((a, b) => cmpStr(mutationId(a), mutationId(b)));
}

/** Price row of a tier, for callers that only have a tier's display name. */
export function tierRow(tier: string) {
  return getPrice(resolveTier(tier));
}

export type { ArchNode };
