import Decimal from "decimal.js";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";
import type { PValue, FigureState } from "@systemcraft/shared";

export const ENGINE_VERSION = "engine-2.3.0";
export const HOURS_PER_MONTH = 730;
export const SECONDS_PER_MONTH = 2_628_000;

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };

const POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000];

/**
 * Storage rule: stored = sign(v) × floor(|v| × 10^scale + 0.5 + 1e-9) ÷ 10^scale.
 * A half rounds away from zero; the tiny term absorbs floating-point error, and grows with values so large that their
 * own error is above it. Negative zero is written as 0.
 */
export function store(v: number, scale = 2): number {
  const p = POW10[scale];
  const s = v < 0 ? -1 : 1;
  const scaled = Math.abs(v) * p;
  const r = (s * Math.floor(scaled + 0.5 + Math.max(1e-9, scaled * 1e-15))) / p;
  return r === 0 ? 0 : r;
}

/** An exact sum of stored amounts. */
export const sum = (xs: number[]): number => xs.reduce((s, x) => s.plus(x), new Decimal(0)).toNumber();

/** ceil applied to the value minus 1e-9. */
export function ceilSafe(v: number): number {
  return Math.ceil(v - 1e-9);
}

/** Round to 6 dp. */
export function r6(x: number): number {
  return store(x, 6);
}

/** Money: round half-up to the cent, as a number (decimal arithmetic). */
export function cents(d: Decimal.Value): number {
  const v = new Decimal(d).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  return v === 0 ? 0 : v;
}

/** Deepest nesting canonicalJSON writes out; anything deeper is replaced by a marker instead of recursing further
 *  (the engine refuses such input anyway; this only keeps hashing from overflowing the stack). */
export const CANONICAL_MAX_DEPTH = 64;

/** Canonical JSON: sorted keys, no undefined. */
export function canonicalJSON(v: unknown, depth = 0): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null) ?? "null";
  if (depth >= CANONICAL_MAX_DEPTH) return JSON.stringify("[too deep]");
  if (Array.isArray(v)) return "[" + v.map((x) => canonicalJSON(x === undefined ? null : x, depth + 1)).join(",") + "]";
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJSON(o[k], depth + 1)).join(",") + "}";
}

export function sha256Hex(s: string): string {
  return bytesToHex(sha256(utf8ToBytes(s)));
}

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function byId<T extends { id: string }>(a: T, b: T): number {
  return cmpStr(a.id, b.id);
}

export function edgeId(e: { from: string; to: string }): string {
  return `${e.from}~${e.to}`;
}

/** Another name, for callers. */
export const edgeKey = edgeId;

/** Money for messages: "$10,932.36". */
export function fmtUsd(x: number): string {
  return `${x < 0 ? "−" : ""}$${Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtNum(x: number, dp = 2): string {
  return Number.isInteger(x) ? x.toLocaleString("en-US") : x.toLocaleString("en-US", { maximumFractionDigits: dp, minimumFractionDigits: 0 });
}

export function pv(
  value: number | null,
  unit: string,
  formula: string,
  inputs: Record<string, number | string>,
  source: string,
  runId: string,
  extra: Partial<PValue> = {},
): PValue {
  return { value, unit, formula, inputs, source, runId, state: "OK", ...extra };
}

/** A figure in a state other than OK (value null). */
export function stateFig(state: FigureState, unit: string, formula: string, runId: string, extra: Partial<PValue> = {}): PValue {
  return { value: null, unit, state, formula, inputs: {}, source: "", runId, ...extra };
}

export function isOk(p: PValue | null | undefined): p is PValue & { value: number } {
  return !!p && (p.state ?? "OK") === "OK" && p.value !== null;
}

/** Long work in steps: it stops at each `yield`, where the caller may let something else run. */
export type Work<T> = Generator<void, T, void>;
/** Does the work in one go. */
export function finish<T>(work: Work<T>): T {
  for (;;) { const s = work.next(); if (s.done) return s.value; }
}
/** Does the work with a pause at each step, so that a server can answer other requests in between. */
export async function finishPausing<T>(work: Work<T>, pause?: () => Promise<void>): Promise<T> {
  for (;;) { const s = work.next(); if (s.done) return s.value; await pause?.(); }
}
