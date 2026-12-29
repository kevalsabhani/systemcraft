// The person's own Anthropic API key and their AI choices. The key is kept for this tab only, or on this device when they
// ask for that. It goes out in one place, `aiHeaders`, on AI requests to this app's own server; it is never put in a
// design, a link, an export or the app's state.
import { safeLS } from "./session";
import { setState } from "./store";

const KEY = "systemcraft.ai.key", CHOICES = "systemcraft.ai.choices";
export const DEFAULT_DAILY_USD = 5;
/** `model` empty = the server's first one */
export interface AiChoices { model: string; dailyUsd: number }

const safeSS = (): Storage | null => { try { return typeof sessionStorage !== "undefined" ? sessionStorage : null; } catch { return null; } };
const read = (s: Storage | null, k: string): string => { try { return s?.getItem(k) ?? ""; } catch { return ""; } };
/** used only when the browser lets the page store nothing: the key then lasts until the page is reloaded */
let unstored = "";

const current = (): string => read(safeSS(), KEY) || read(safeLS(), KEY) || unstored;
export const isRemembered = (): boolean => read(safeLS(), KEY) !== "";
/** "sk-ant-…3f9a": enough to tell two keys apart. Null without a key. */
export const keyHint = (): string | null => { const k = current(); return k ? `${k.startsWith("sk-ant-") ? "sk-ant-" : ""}…${k.slice(-4)}` : null; };

/** On a page without HTTPS anyone on the network could read the key. Browsers also count localhost as safe. */
export const canSendKey = (): boolean => typeof window === "undefined" || window.isSecureContext !== false;

/** What is wrong with a typed key, in words, or null. */
export function keyProblem(typed: string): string | null {
  const k = typed.trim();
  if (!k) return "Enter your API key.";
  if (!/^[A-Za-z0-9._~+/=:-]{16,512}$/.test(k)) return "That does not look like an API key. Copy it again from the Anthropic Console.";
  return null;
}

export function saveKey(typed: string, remember: boolean): void {
  removeKey();
  const k = typed.trim(), to = remember ? safeLS() : safeSS();
  try { if (!to) throw new Error("no storage"); to.setItem(KEY, k); } catch { unstored = k; }
  setState({ hasAiKey: true });
}
/** Keep the saved key, but change how long. */
export function rememberKey(remember: boolean): void { const k = current(); if (k) saveKey(k, remember); }
export function removeKey(): void {
  unstored = "";
  for (const s of [safeSS(), safeLS()]) try { s?.removeItem(KEY); } catch { /* nothing was stored */ }
  setState({ hasAiKey: false });
}

export function aiChoices(): AiChoices {
  try {
    const c = JSON.parse(read(safeLS(), CHOICES) || "{}") as Partial<AiChoices>;
    return { model: typeof c.model === "string" ? c.model : "", dailyUsd: typeof c.dailyUsd === "number" && c.dailyUsd >= 0 ? c.dailyUsd : DEFAULT_DAILY_USD };
  } catch { return { model: "", dailyUsd: DEFAULT_DAILY_USD }; }
}
export function saveChoices(c: AiChoices): void { try { safeLS()?.setItem(CHOICES, JSON.stringify(c)); } catch { /* the defaults stay */ } }

/** The headers of an AI request. `typed`: a key that is being tested before it is saved. */
export function aiHeaders(typed?: { key: string; model: string }): Record<string, string> {
  const k = typed?.key.trim() || current();
  if (!k || !canSendKey()) return {};
  const c = aiChoices(), model = typed ? typed.model : c.model;
  return { "x-ai-key": k, "x-ai-daily-usd": String(c.dailyUsd), ...(model ? { "x-ai-model": model } : {}) };
}

/** Called once at the start: is there a key, and tell this tab when another one adds or removes it. */
export function watchKey(): () => void {
  const look = () => setState({ hasAiKey: current() !== "" });
  look();
  window.addEventListener("storage", look);
  return () => window.removeEventListener("storage", look);
}
