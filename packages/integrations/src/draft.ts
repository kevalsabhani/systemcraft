// What the importers share: collecting parts and connections, and turning them into a design the engine accepts.
import type { Architecture, ArchEdge, ArchNode, LineItem, NodeConfig } from "@systemcraft/shared";
import type { Observed } from "@systemcraft/engine";
import { CAPACITY_MODEL_VERSION, getPrice, getType, BASE_PRICE_BOOK, WORKLOAD_DEFAULTS } from "@systemcraft/knowledge";

/** found: read from the file. assumed: a value the file does not have, for the person to check. ignored: left out. */
export interface ImportNote { level: "found" | "assumed" | "ignored"; text: string }
export interface ImportResult {
  architecture: Architecture;
  notes: ImportNote[];
  /** each part's name in the source file → its id in the design */
  sources: Record<string, string>;
  /** what was measured of each part, when the source has it */
  observed?: Observed;
}
export class ImportError extends Error {}

const MAX_PARTS = 200, MAX_CONNECTIONS = 400;
const vcpuTier: Record<string, number> = { "compute.small": 1, "compute.medium": 2, "compute.large": 4 };

export class Draft {
  notes: ImportNote[] = [];
  private nodes: ArchNode[] = [];
  private bySource = new Map<string, string>();
  private links = new Map<string, { from: string; to: string }>();
  private counts = new Map<string, number>();
  private extras: LineItem[] = [];
  /** the real size of a part about to be added, by its label, when it is larger than any size with a price */
  private larger = new Map<string, string>();

  note(level: ImportNote["level"], text: string) { if (!this.notes.some((n) => n.text === text)) this.notes.push({ level, text }); }

  add(source: string, type: string, label: string, size: string | undefined, replicas: number, config: NodeConfig = {}): void {
    const t = getType(type);
    if (!t) throw new ImportError(`unknown component type ${type}`);
    if (this.nodes.length >= MAX_PARTS) throw new ImportError(`The file has more than ${MAX_PARTS} components SystemCraft can draw. Import one service or module at a time.`);
    const n = (this.counts.get(t.idPrefix) ?? 0) + 1;
    this.counts.set(t.idPrefix, n);
    const id = `${t.idPrefix}${n}`;
    const copies = Math.max(1, Math.round(replicas) || 1), tier = { instanceSize: size ?? t.defaultTier, replicas: Math.min(copies, t.maxReplicas) };
    const real = this.larger.get(label);
    this.larger.delete(label);
    if (copies > tier.replicas && t.maxReplicas > 1) this.note("assumed", `${label} runs ${copies} replicas. One ${t.label} holds at most ${t.maxReplicas} here, so the cost and capacity of the other ${copies - tier.replicas} are missing.`);
    const missing = { ...(real ? { size: real } : {}), ...(copies > tier.replicas && t.maxReplicas > 1 ? { copies } : {}) };
    this.nodes.push({ id, type, label: label.slice(0, 200), tier, ...(Object.keys(missing).length ? { actual: { ...missing, as: { ...tier } } } : {}), config });
    this.bySource.set(source, id);
  }
  /** `label` really has this size, and is drawn as a smaller one: its total is marked as incomplete. */
  tooLarge(label: string, size: string) { this.larger.set(label, size.replace(/[^\w. -]/g, "").slice(0, 60)); }
  /** A charge that belongs to no part. */
  extra(priceId: string, quantity: number) { const e = this.extras.find((x) => x.priceId === priceId); if (e) e.quantity += quantity; else this.extras.push({ priceId, quantity }); }
  has(source: string) { return this.bySource.has(source); }
  labelOf(source: string) { const id = this.bySource.get(source), n = this.nodes.find((x) => x.id === id); return n?.label ?? source; }
  typeOf(source: string) { const id = this.bySource.get(source); return this.nodes.find((n) => n.id === id)?.type; }

  link(from: string, to: string): void {
    const a = this.bySource.get(from), b = this.bySource.get(to);
    if (a && b && a !== b) this.links.set(`${a}>${b}`, { from: a, to: b });
  }

  /** Turn `from → to` round, when it is there: a worker named after its job receives from its queue. */
  turn(from: string, to: string): void {
    const a = this.bySource.get(from), b = this.bySource.get(to);
    if (!a || !b || !this.links.delete(`${a}>${b}`)) return;
    this.links.set(`${b}>${a}`, { from: b, to: a });
    this.note("assumed", `${from} takes its work from ${to}, going by its name.`);
  }

  /** The container size with at least this much CPU. */
  computeSize(vcpu: number, label: string): string {
    const fit = Object.entries(vcpuTier).find(([, v]) => v >= vcpu)?.[0];
    if (!fit) this.tooLarge(label, `${vcpu} vCPU`);
    if (!fit) this.note("assumed", `${label} has ${vcpu} vCPU. The largest size here has 4, so its capacity and cost are understated.`);
    else if (vcpuTier[fit] !== vcpu) this.note("assumed", `${label} has ${vcpu} vCPU, drawn as the next size up (${vcpuTier[fit]} vCPU).`);
    return fit ?? "compute.large";
  }

  finish(name: string, from: string): ImportResult {
    if (!this.nodes.length) throw new ImportError(`No components that SystemCraft can draw were found in this ${from}.`);
    const type = new Map(this.nodes.map((n) => [n.id, getType(n.type)!]));
    let edges = [...this.links.values()];
    // two services that name each other: keep the first, as the engine needs requests to flow one way
    const kept: typeof edges = [];
    const reaches = (a: string, b: string): boolean => a === b || kept.some((e) => e.from === a && reaches(e.to, b));
    for (const e of edges) {
      if (reaches(e.to, e.from)) this.note("ignored", `${this.label(e.from)} → ${this.label(e.to)}: it would close a loop. Requests must flow one way.`);
      else kept.push(e);
    }
    edges = kept;
    if (edges.length > MAX_CONNECTIONS) throw new ImportError(`The file has more than ${MAX_CONNECTIONS} connections.`);
    const out: ArchEdge[] = edges.map((e) => {
      const src = type.get(e.from)!.role, dst = type.get(e.to)!.role;
      return { ...e, mode: src === "queue" ? "async" : "sync", traffic: src === "queue" || dst === "queue" ? "write" : "both", ratio: 1 };
    });
    // a cache beside a database: reads go through the cache and its misses reach the database; writes go straight there
    for (const c of this.nodes.filter((n) => type.get(n.id)!.role === "cache")) {
      for (const user of out.filter((e) => e.to === c.id).map((e) => e.from)) {
        const dbs = out.filter((e) => e.from === user && type.get(e.to)!.role === "datastore" && !type.get(e.to)!.id.includes("object"));
        out.find((e) => e.from === user && e.to === c.id)!.traffic = "read";
        if (dbs.length !== 1) continue;
        dbs[0].traffic = "write";
        if (!out.some((e) => e.from === c.id && e.to === dbs[0].to)) out.push({ from: c.id, to: dbs[0].to, mode: "sync", traffic: "read", ratio: 1 });
      }
      this.note("assumed", `${this.label(c.id)}: 80% of reads are answered by the cache. Set the real hit ratio on the component.`);
      c.config.cacheHitRatio ??= 0.8;
    }
    const linked = new Set(out.flatMap((e) => [e.from, e.to]));
    const alone = this.nodes.filter((n) => !linked.has(n.id));
    if (alone.length && this.nodes.length > 1) this.note("assumed", `Not connected to anything in the file, so draw the connection or delete them: ${alone.map((n) => this.label(n.id)).join(", ")}.`);
    if (out.length) this.note("assumed", "Every request makes one call along each connection. Set the ratio on a connection that is used less or more often.");
    this.note("assumed", `Traffic: ${WORKLOAD_DEFAULTS.rps} requests a second, ${WORKLOAD_DEFAULTS.readRatio * 100}% reads. This file does not say, so set your own under Workload.`);
    this.layout(out);
    return {
      architecture: {
        id: "imported", name, profile: "production", priceBookVersion: BASE_PRICE_BOOK.version, capacityModelVersion: CAPACITY_MODEL_VERSION,
        workload: { rps: WORKLOAD_DEFAULTS.rps, readRatio: WORKLOAD_DEFAULTS.readRatio, avgPayloadKB: WORKLOAD_DEFAULTS.avgPayloadKB },
        constraints: { budgetMonthlyUSD: null, maxLatencyMs: null }, nodes: this.nodes, edges: out, ...(this.extras.length ? { lineItems: this.extras } : {}),
      },
      notes: this.notes, sources: Object.fromEntries(this.bySource),
    };
  }
  private label(id: string) { return this.nodes.find((n) => n.id === id)?.label ?? id; }

  /** Columns by distance from the entry. */
  private layout(edges: ArchEdge[]) {
    const col = new Map(this.nodes.map((n) => [n.id, 0]));
    for (let i = 0; i < this.nodes.length; i++) { // the graph has no loops, so this settles within one pass per node
      let moved = false;
      for (const e of edges) if (col.get(e.to)! <= col.get(e.from)!) { col.set(e.to, col.get(e.from)! + 1); moved = true; }
      if (!moved) break;
    }
    const used = new Map<number, number>();
    for (const n of this.nodes) { const c = col.get(n.id)!, r = used.get(c) ?? 0; used.set(c, r + 1); n.position = { x: 60 + c * 260, y: 60 + r * 150 }; }
  }
}

/** Requests a second one machine with this many vCPUs serves, as the chart's containers do. */
export const rpsForVcpu = (vcpu: number) => vcpu * (getPrice("compute.small")?.capacityRps ?? 250);
