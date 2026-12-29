// One AI run: who asked, the spend it reserves and settles, the steps it records, and what may stand in a prompt.
import type { AiNotice } from "@systemcraft/shared";
import { config } from "./config";
import { type ErrorKind, type StructuredCall, type StructuredResult, callStructured, errorKind, usageOfError } from "./llm";
import { type Payer, type Refused, checkCall, reserveCall, settleCall, usdFor } from "./meter";
import type { TraceStore } from "./traces";
import { type AiAccess, hideKeys } from "./user-key";
import { randomUUID } from "node:crypto";

export interface AiCtx {
  /** whose AI runs these are, and whose daily limit they count against */
  session: string;
  /** the key, model and daily limit of the person who asked; without it, code answers */
  access?: AiAccess | null;
  /** why code answers instead of the model, for the person who asked */
  notice?: AiNotice;
  traces: TraceStore;
  /** the request's overall deadline for LLM calls */
  signal?: AbortSignal;
  /** set when the person asked to stop: unlike the deadline, it ends the search too */
  stopped?: AbortSignal;
  /** the signed-in person's team, which can also open the run's steps */
  org?: string;
  /** tells a waiting person what is happening (background jobs) */
  progress?: (text: string) => void;
  /** set in a worker thread, which has no key: the server's own thread checks the meter and calls the model */
  elsewhere?: { available: () => Promise<Available>; llm: <T>(tok: Tok, call: LlmCall) => Promise<StructuredResult<T>> };
}

type Available = { ok: true } | { ok: false; reason: string };
type LlmCall = Omit<StructuredCall, "access" | "signal" | "beforeRound">;

/** An error in what the client sent: its message is safe to show and the route answers 400. */
export class BadRequest extends Error {}

/** The meter stopped an LLM call before or during it. */
export class CapReached extends Error {
  constructor(public code: Refused["code"]) { super(code === "limit" ? "daily limit reached" : "spend ledger unavailable"); }
}

export type Tok = { inputTokens: number; outputTokens: number };

const usd = (n: number) => `$${n.toFixed(2)}`;
const NOTICES: Record<ErrorKind, AiNotice> = {
  key: { code: "key_refused", message: "Anthropic refused your API key. Check it in AI settings." },
  credit: { code: "no_credit", message: "Your Anthropic account has no credit left, or its spend limit is reached. Add credit in the Anthropic Console." },
  model: { code: "model", message: "Your API key cannot use this model. Choose another one in AI settings." },
  rate_limit: { code: "rate_limit", message: "Your Anthropic account has reached its rate limit. Wait a minute and try again." },
  timeout: { code: "unreachable", message: "The AI took too long to answer. Try again." },
  unreachable: { code: "unreachable", message: "The AI provider could not be reached. Try again in a few minutes." },
  provider: { code: "unreachable", message: "The AI provider had a problem. Try again in a few minutes." },
  bad_request: { code: "failed", message: "The AI provider could not handle this request." },
  other: { code: "failed", message: "The AI did not give a usable answer." },
};
const stopped = (code: Refused["code"], a: AiAccess): AiNotice => (code === "limit"
  ? { code: "limit", message: `Your daily AI limit of ${usd(a.dailyUsd)} has no room for this request. Raise it in AI settings, or wait until midnight UTC.` }
  : { code: "paused", message: "AI is paused because its cost cannot be counted right now." });
/** The notice for a call to the provider that failed. */
export const noticeFor = (e: unknown): AiNotice => NOTICES[errorKind(e)];

const payer = (ctx: AiCtx, a: AiAccess): Payer => ({ who: ctx.session, dailyUsd: a.dailyUsd, org: ctx.org });
/** what the prompt of a call may come to, for its estimate */
const PROMPT_TOKENS = 20_000;

/**
 * Every LLM call goes through here. It reserves an estimate on the person's daily limit first (so concurrent requests
 * cannot all pass the check), checks the limit again before every model round, records the tokens actually used even when
 * the call fails, and adds them to the request's running total `tok`.
 */
export async function llm<T>(ctx: AiCtx, tok: Tok, call: LlmCall): Promise<StructuredResult<T>> {
  if (ctx.elsewhere) return ctx.elsewhere.llm<T>(tok, call);
  const a = ctx.access;
  if (!a) throw new Error("no API key");
  const who = payer(ctx, a);
  const r = await reserveCall(who, usdFor(a.model, PROMPT_TOKENS, call.maxTokens ?? 16000));
  if (!r.ok) { ctx.notice = stopped(r.code, a); throw new CapReached(r.code); }
  let used: Tok = { inputTokens: 0, outputTokens: 0 };
  try {
    const res = await callStructured<T>({
      ...call,
      access: a,
      signal: ctx.signal,
      beforeRound: async (soFar) => { const c = await checkCall(who, usdFor(a.model, soFar.inputTokens, soFar.outputTokens), r.id); if (!c.ok) throw new CapReached(c.code); },
    });
    used = res.usage;
    return res;
  } catch (e) {
    used = usageOfError(e) ?? used;
    ctx.notice = e instanceof CapReached ? stopped(e.code, a) : noticeFor(e);
    throw e;
  } finally {
    await settleCall(r.id, { ...used, usd: usdFor(a.model, used.inputTokens, used.outputTokens) });
    tok.inputTokens += used.inputTokens;
    tok.outputTokens += used.outputTokens;
  }
}

export const PROMPT_VERSION = "prompts-2026-12-24.1";


export class AiRun {
  id = "air_" + randomUUID().replace(/-/g, "").slice(0, 16);
  seq = 0;
  constructor(private ctx: AiCtx, public kind: string) {}
  async step(kind: string, data: unknown, summary = kind) {
    this.seq++;
    // people paste their key into questions too, so it comes out of everything that is kept
    const hide = (t: string) => this.ctx.access?.key.hide(t) ?? hideKeys(t);
    const kept = data === undefined ? undefined : JSON.parse(hide(JSON.stringify(data)));
    await this.ctx.traces.append({ kind: `ai.${this.kind}`, sessionId: this.ctx.session, orgId: this.ctx.org, summary: hide(`${this.id} #${this.seq} ${summary}`), payload: { aiRunId: this.id, seq: this.seq, kind, data: kept } });
  }
}

export const sanitiseLabel = (s: string, max = 64) => s.replace(/[\u0000-\u001f<>]/g, "").slice(0, max);

export const dataBlock = (tag: string, text: string) => `<${tag}>\n${text.replace(new RegExp(`</?${tag}>`, "gi"), (m) => m.replace("<", "&lt;"))}\n</${tag}>`;


export const TOKEN_RULES = `Write every quantity as a token and never type a digit, a currency sign, a percent sign, a multiplication sign, or the words "feasible" and "infeasible".
Tokens: {{f12}} a figure from a summary table; {{cmp3}} a difference from the compare tool; {{node:db1}} a node; {{verdict:a}} the engine's verdict for run a; {{m4}} a change from the list.
Use only the handles, node IDs and run aliases you were given for this question. Do not write quantities in words either (no "twice", "half", "double", "dozen", "percent", "thousand", "one second", "order of magnitude"). Say whether a run passes only with its {{verdict:...}} token. When you say that one option is cheaper, dearer, faster or slower than another, cite the {{cmp...}} difference in the same sentence. {{run:a}} is the name of run a.
Use plain English words only: a word that the checker does not know is refused, so no slang, no invented words and no other language.
Reply with one JSON object that matches the reply contract and nothing else.`;

/** May this run call the model? When not, the notice says why. */
export async function llmAvailable(ctx: AiCtx): Promise<Available> {
  if (ctx.elsewhere) return ctx.elsewhere.available();
  if (!config.liveAi) ctx.notice = { code: "paused", message: "AI is paused on this server for now. Answers come from code." };
  else if (!ctx.access) ctx.notice = { code: "no_key", message: "Add your Anthropic API key in AI settings to get answers written by AI." };
  else {
    const c = await checkCall(payer(ctx, ctx.access));
    if (c.ok) return { ok: true };
    ctx.notice = stopped(c.code, ctx.access);
  }
  return { ok: false, reason: ctx.notice.code };
}
