// The only module that touches the Anthropic SDK: adaptive thinking, explicit effort per route, tool_choice auto with
// strict tools, structured output for the final JSON reply (each caller gives its schema), server-side refusal fallback on.
// Every call uses the key and model of the person who asked. The SDK's own errors do not leave this file: they can repeat
// what was sent, so they become an LlmFailure whose text holds no key.
import Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam, BetaToolUnion, BetaContentBlock, BetaToolResultBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";

/** One turn of a conversation with the model. The rest of the server knows the provider only through this file. */
export type ChatMessage = BetaMessageParam;
import { count, observe } from "./metrics";
import { config } from "./config";
import type { Model } from "./models";
import { type AiAccess, type UserKey, hideKeys } from "./user-key";

const ANTHROPIC = "https://api.anthropic.com";
/** The host that receives people's keys. */
export const keyGoesTo = (): string => new URL(config.baseUrl || ANTHROPIC).host;

/** A client for one request. A key given in code is the only one the SDK uses: it does not look for another in the
 *  environment. An empty key never gets this far (readAccess), and stops here if it did. */
function clientFor(key: UserKey, maxRetries: number, timeout: number): Anthropic {
  const apiKey = key.reveal();
  if (!apiKey) throw new Error("no API key");
  return new Anthropic({ apiKey, baseURL: config.baseUrl || ANTHROPIC, maxRetries, timeout, logLevel: "off" });
}

export interface ToolSpec {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  run: (input: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface StructuredCall {
  access: Pick<AiAccess, "key" | "model">;
  system: string;
  messages: BetaMessageParam[];
  schema: Record<string, unknown>;
  effort: "low" | "medium" | "high";
  tools?: ToolSpec[];
  maxTokens?: number;
  maxToolRounds?: number;
  /** aborts the call (and its retries) when the request's overall deadline passes */
  signal?: AbortSignal;
  /** called before every model round with the tokens this call has used so far; throw to stop (the daily limit) */
  beforeRound?: (soFar: { inputTokens: number; outputTokens: number }) => void | Promise<void>;
}

export interface StructuredResult<T> {
  value: T;
  rawText: string;
  messages: BetaMessageParam[];
  usage: { inputTokens: number; outputTokens: number };
  toolCalls: { name: string; input: unknown }[];
  stopReason: string | null;
}

export class LlmRefusal extends Error {}
/** A call that the provider refused or that never reached it. Its text is safe to keep and to show. */
export class LlmFailure extends Error {
  constructor(public kind: ErrorKind, message: string) { super(message); }
}

type Tokens = { inputTokens: number; outputTokens: number };
const USAGE = Symbol("llmUsage");

/** The tokens a failed call had already used (attached to the error it threw), or null. */
export function usageOfError(e: unknown): Tokens | null {
  return e && typeof e === "object" && USAGE in e ? (e as { [USAGE]: Tokens })[USAGE] : null;
}

export async function callStructured<T>(call: StructuredCall): Promise<StructuredResult<T>> {
  const usage = { inputTokens: 0, outputTokens: 0 };
  try {
    return await callStructuredInner<T>(call, usage);
  } catch (e) {
    const err = safe(e, call.access.key);
    try { Object.defineProperty(err, USAGE, { value: { ...usage }, enumerable: false }); } catch { /* frozen error: usage is lost */ }
    throw err;
  }
}

async function callStructuredInner<T>(call: StructuredCall, usage: Tokens): Promise<StructuredResult<T>> {
  const c = clientFor(call.access.key, 2, 120_000);
  const messages = [...call.messages];
  const tools: BetaToolUnion[] = (call.tools ?? []).map((t) => ({ name: t.name, description: t.description, input_schema: t.input_schema as never, strict: true }));
  const toolCalls: { name: string; input: unknown }[] = [];
  const maxRounds = call.maxToolRounds ?? 6;
  let cutOff = false;
  for (let round = 0; round <= maxRounds; round++) {
    call.signal?.throwIfAborted();
    await call.beforeRound?.({ ...usage });
    const params: Record<string, unknown> = {
      model: call.access.model.id,
      max_tokens: call.maxTokens ?? 16000,
      thinking: { type: "adaptive" },
      output_config: { effort: call.effort, format: { type: "json_schema", schema: call.schema } },
      // Prompt caching: one breakpoint after tools + system, one on the newest message. Each tool round re-sends the
      // whole conversation, so the repeated prefix is read from the cache at a fraction of the input price.
      system: [{ type: "text", text: call.system, cache_control: { type: "ephemeral" } }],
      messages: withCacheBreakpoint(messages),
    };
    if (tools.length) {
      params.tools = tools;
      // the last round allows no tool call, so the model writes its answer with what it has instead of running out
      params.tool_choice = { type: round === maxRounds ? "none" : "auto" };
    }
    if (config.fallbacks) { params.betas = ["server-side-fallback-2026-07-01"]; params.fallbacks = "default"; }
    const began = performance.now();
    const res = await c.beta.messages.create(params as never, { signal: call.signal }).then(
      (r) => { count("systemcraft_llm_calls_total", { outcome: "ok" }); observe("systemcraft_llm_call_seconds", {}, (performance.now() - began) / 1000); return r; },
      // a key, credit or rate problem is the person's own to solve, so it does not count as a fault that wakes someone up
      (e) => { const kind = errorKind(e); count("systemcraft_llm_calls_total", { outcome: ["key", "credit", "rate_limit", "model"].includes(kind) ? "refused" : "error" }); count("systemcraft_llm_errors_total", { kind }); throw e; },
    ) as unknown as { content: BetaContentBlock[]; stop_reason: string | null; usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null } };
    // cached input is reported apart from input_tokens; count it at its price (a write is 1.25×) so that the meter and
    // the daily limit see what the call really cost
    const input = res.usage.input_tokens + Math.ceil((res.usage.cache_creation_input_tokens ?? 0) * 1.25 + (res.usage.cache_read_input_tokens ?? 0) * call.access.model.cachedShare);
    usage.inputTokens += input;
    usage.outputTokens += res.usage.output_tokens;
    count("systemcraft_llm_tokens_total", { direction: "input" }, input);
    count("systemcraft_llm_tokens_total", { direction: "output" }, res.usage.output_tokens);
    if (res.stop_reason === "refusal") count("systemcraft_llm_errors_total", { kind: "refusal" });
    if (res.stop_reason === "refusal") throw new LlmRefusal("The model declined this request.");
    // the output broke its schema and was cut off there: none of it may be used, and asking again can work
    if (res.stop_reason === "schema_enforcement_failed") {
      count("systemcraft_llm_errors_total", { kind: "schema" });
      if (cutOff) throw new Error("model output did not match its schema");
      cutOff = true; round--;
      continue;
    }
    messages.push({ role: "assistant", content: res.content as never });
    const uses = res.content.filter((b) => b.type === "tool_use") as Extract<BetaContentBlock, { type: "tool_use" }>[];
    if (res.stop_reason === "tool_use" && uses.length) {
      const results: BetaToolResultBlockParam[] = [];
      for (const u of uses) {
        const spec = call.tools?.find((t) => t.name === u.name);
        toolCalls.push({ name: u.name, input: u.input });
        try {
          const out = spec ? await spec.run(u.input as Record<string, unknown>) : { error: `unknown tool ${u.name}` };
          results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: u.id, content: `Error: ${(e as Error).message}`, is_error: true });
        }
      }
      messages.push({ role: "user", content: results });
      continue;
    }
    const text = res.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("");
    if (res.stop_reason === "max_tokens") throw new Error("model output hit max_tokens before finishing");
    let value: T;
    try { value = JSON.parse(text) as T; } catch { throw new Error("model returned non-JSON output"); }
    return { value, rawText: text, messages, usage, toolCalls, stopReason: res.stop_reason };
  }
  throw new Error("too many tool rounds");
}

/** A copy of the messages with a cache breakpoint on the last block of the newest message (the stored history is
 *  left unmarked, so breakpoints never pile up past the API's limit of four). */
export function withCacheBreakpoint(messages: BetaMessageParam[]): BetaMessageParam[] {
  if (!messages.length) return messages;
  const last = messages[messages.length - 1];
  const content = last.content as string | Record<string, unknown>[] | undefined;
  const blocks: Record<string, unknown>[] = typeof content === "string" ? [{ type: "text", text: content }] : [...(content ?? [])];
  if (!blocks.length) return messages;
  blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: { type: "ephemeral" } };
  return [...messages.slice(0, -1), { ...last, content: blocks as never }];
}

/** Ask for the model's description: it needs a working key, writes nothing and costs nothing. Throws an LlmFailure. */
export async function tryKey(access: { key: UserKey; model: Model }): Promise<void> {
  try { await clientFor(access.key, 0, 10_000).models.retrieve(access.model.id); } catch (e) { throw safe(e, access.key); }
}

/** An error that cannot repeat the key. */
function safe(e: unknown, key: UserKey): Error {
  if (e instanceof Anthropic.AnthropicError) return new LlmFailure(errorKind(e), describeLlmError(e, (t) => key.hide(t)));
  const err = e instanceof Error ? e : new Error(String(e));
  return key.hide(err.message) === err.message ? err : new Error(key.hide(err.message));
}

/** A fixed set of kinds, for the metrics and for what a person is told: what to do differs for each. */
export type ErrorKind = "timeout" | "unreachable" | "key" | "rate_limit" | "credit" | "model" | "provider" | "bad_request" | "other";
export function errorKind(e: unknown): ErrorKind {
  if (e instanceof LlmFailure) return e.kind;
  if (e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionTimeoutError || (e as Error)?.name === "AbortError" || (e as Error)?.name === "TimeoutError") return "timeout";
  if (e instanceof Anthropic.APIConnectionError) return "unreachable";
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return "key";
  if (e instanceof Anthropic.RateLimitError) return "rate_limit";
  if (e instanceof Anthropic.NotFoundError) return "model";
  if (e instanceof Anthropic.APIError) return e.status === 402 || /credit|budget|billing/i.test(e.message) ? "credit" : (e.status ?? 0) >= 500 ? "provider" : "bad_request";
  return "other";
}

/** What went wrong, for the run's steps and the log. */
export function describeLlmError(e: unknown, hide: (text: string) => string = hideKeys): string {
  if (e instanceof LlmRefusal || e instanceof LlmFailure) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return "the provider refused the API key";
  if (e instanceof Anthropic.RateLimitError) return "LLM rate limited";
  if (e instanceof Anthropic.APIConnectionError) return "LLM provider unreachable";
  if (e instanceof Anthropic.APIUserAbortError || (e as Error)?.name === "AbortError" || (e as Error)?.name === "TimeoutError") return "LLM request took too long and was stopped";
  if (e instanceof Anthropic.APIError) {
    // the provider's own message says what to fix (for example "Your credit balance is too low…"). A gateway may repeat
    // the key in it: that goes before the text is cut to length, so that no part of it is left
    const body = e.error as { error?: { message?: unknown } } | undefined;
    const msg = typeof body?.error?.message === "string" ? hide(body.error.message).slice(0, 200) : "";
    return `LLM error ${e.status ?? ""}${msg ? `: ${msg}` : ""}`.trim();
  }
  return hide((e as Error)?.message ?? "LLM error");
}
