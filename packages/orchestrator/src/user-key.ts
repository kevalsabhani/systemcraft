// Bring Your Own Key: what a person sends with an AI request, in headers. The key lives as long as that request, or the
// background job it starts. It is never stored, and `hide` takes it out of any text that is kept or shown.
import { MODELS, type Model } from "./models";
import { Invalid } from "./validate";

export const DEFAULT_DAILY_USD = 5;
const MAX_DAILY_USD = 10_000;

/** A key that cannot be printed: JSON, templates and the inspector all show "[key]". */
export class UserKey {
  #value: string;
  constructor(value: string) { this.#value = value; }
  reveal(): string { return this.#value; }
  /** `text` without this key, and without anything that looks like an Anthropic key */
  hide(text: string): string { return hideKeys(this.#value ? text.replaceAll(this.#value, "[key]") : text); }
  toString(): string { return "[key]"; }
  toJSON(): string { return "[key]"; }
}

export const hideKeys = (text: string): string => text.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[key]");

export interface AiAccess { key: UserKey; model: Model; dailyUsd: number }

/** The person's key, model and daily limit; null without a key. A value that cannot be right is refused, never repeated. */
export function readAccess(headers: Record<string, string | string[] | undefined>): AiAccess | null {
  const key = headers["x-ai-key"], model = headers["x-ai-model"], limit = headers["x-ai-daily-usd"];
  if (key === undefined || key === "") return null;
  if (typeof key !== "string" || !/^[A-Za-z0-9._~+/=:-]{16,512}$/.test(key)) throw new Invalid("That does not look like an API key. Copy it again from the Anthropic Console.");
  const chosen = model === undefined || model === "" ? MODELS[0] : MODELS.find((m) => m.id === model);
  if (!chosen) throw new Invalid("That model is not available here. Choose one in AI settings.");
  const dailyUsd = limit === undefined || limit === "" ? DEFAULT_DAILY_USD : Number(limit);
  if (!Number.isFinite(dailyUsd) || dailyUsd < 0 || dailyUsd > MAX_DAILY_USD) throw new Invalid(`The daily limit must be an amount from 0 to ${MAX_DAILY_USD}.`);
  return { key: new UserKey(key), model: chosen, dailyUsd };
}
