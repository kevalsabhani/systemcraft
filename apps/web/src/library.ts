// My designs: every design a person has made or changed, each under its own key in this browser. One key per design means
// that two tabs with different designs never write over each other, and that saving an edit rewrites one design, not all.
import type { Architecture } from "@systemcraft/shared";
import { stamped } from "@systemcraft/knowledge";
import { safeLS } from "./session";

/** `team`: it came from a team's saved design, so it leaves this browser at sign-out */
export interface MyDesign { id: string; arch: Architecture; /** last changed */ at: string; team?: boolean }

export const DESIGN_KEY = "systemcraft.my.";
const newestFirst = (a: MyDesign, b: MyDesign) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

/** All designs, newest first. `unread` counts those that this version cannot open; they stay where they are. */
export function readDesigns(parse: (x: unknown) => Architecture): { designs: MyDesign[]; unread: number } {
  const ls = safeLS(), designs: MyDesign[] = [];
  let unread = 0;
  for (let i = 0; i < (ls?.length ?? 0); i++) {
    const key = ls!.key(i);
    if (!key?.startsWith(DESIGN_KEY)) continue;
    try {
      const v = JSON.parse(ls!.getItem(key)!) as { at?: unknown; team?: unknown; arch: unknown };
      designs.push({ id: key.slice(DESIGN_KEY.length), arch: parse(v.arch), at: typeof v.at === "string" ? v.at : "", ...(v.team === true ? { team: true } : {}) });
    } catch { unread++; }
  }
  return { designs: designs.sort(newestFirst), unread };
}

export const designText = (d: MyDesign): string => JSON.stringify({ at: d.at, ...(d.team ? { team: true } : {}), arch: stamped(d.arch) });
export const dropDesign = (id: string) => { try { safeLS()?.removeItem(DESIGN_KEY + id); } catch { /* storage is off, so nothing was kept */ } };
export const withDesign = (all: MyDesign[], d: MyDesign): MyDesign[] => [d, ...all.filter((x) => x.id !== d.id)].sort(newestFirst);

const sorted = (x: unknown): unknown => (Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)])) : x);
/** The same text for the same design, wherever its parts stand on the canvas and in whatever order its fields are. */
export const contentKey = ({ schemaVersion: _v, ...a }: Architecture & { schemaVersion?: number }): string =>
  JSON.stringify(sorted({ ...a, nodes: a.nodes.map(({ position: _p, ...n }) => n) }));
