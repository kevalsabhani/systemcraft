// All runtime configuration comes from environment variables. Nothing here is required.
// There is no AI key here: each person brings their own (user-key.ts).
import { availableParallelism } from "node:os";
import { VERSION } from "@systemcraft/knowledge";

/** A typo must stop the server: NaN compares false with everything, so a limit that is not a number would never stop anything. */
function amount(name: string, fallback: number): number {
  const v = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(v) || v < 0) throw new Error(`${name} must be a number of zero or more, not "${process.env[name]}"`);
  return v;
}

/** A whole number from 1 up, for the same reason. */
function whole(name: string, fallback: number, max = Number.MAX_SAFE_INTEGER, min = 1): number {
  const v = amount(name, fallback);
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} must be a whole number from ${min} to ${max}, not "${process.env[name]}"`);
  return v;
}

/** A switch. Anything but "on" and "off" stops the server: a typo must not leave on what someone meant to switch off. */
function onOff(name: string, fallback: "on" | "off"): boolean {
  const v = (process.env[name] || fallback).trim().toLowerCase();
  if (v !== "on" && v !== "off") throw new Error(`${name} must be "on" or "off", not "${process.env[name]}"`);
  return v === "on";
}

/** Cloudflare's own addresses, from https://www.cloudflare.com/ips (read on 2026-12-27; they change about once in years) */
export const CLOUDFLARE = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
  "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];

export const config = {
  port: whole("PORT", 8080, 65_535),
  /** this machine only, unless HOST opens it (the container image and a server behind a proxy set it themselves) */
  host: process.env.HOST ?? "127.0.0.1",
  /** LIVE_AI=off stops every call to the AI provider, for an incident; answers from code go on */
  liveAi: onOff("LIVE_AI", "on"),
  /** an Anthropic-compatible gateway (for example a LiteLLM proxy serving /v1/messages); empty = api.anthropic.com.
   *  A gateway with a private CA also needs NODE_EXTRA_CA_CERTS=/path/to/ca-bundle.crt in the same environment. */
  baseUrl: process.env.ANTHROPIC_BASE_URL ?? "",
  /** the gateway's own name for its model (for example sonnet-prod); used only with ANTHROPIC_BASE_URL. Without it,
   *  people choose from the list in models.ts. */
  gatewayModel: process.env.LLM_MODEL ?? "",
  /** server-side refusal fallback; set LLM_FALLBACKS=off to disable. Turn it off behind a LiteLLM gateway, which
   *  reads a body field named `fallbacks` as its own router setting. */
  fallbacks: onOff("LLM_FALLBACKS", "on"),
  databaseUrl: process.env.DATABASE_URL ?? "",
  dataDir: process.env.DATA_DIR ?? "./data",
  staticDir: process.env.STATIC_DIR ?? "",
  /** $ per million tokens of the gateway's model, for the daily limits */
  inputUsdPerMTok: amount("LLM_INPUT_USD_PER_MTOK", 4),
  outputUsdPerMTok: amount("LLM_OUTPUT_USD_PER_MTOK", 20),
  /** overall wall-clock limit for one AI request's LLM calls (retries included), under nginx's 600 s */
  aiDeadlineMs: whole("AI_DEADLINE_MS", 240_000, 3_600_000),
  /** AI routes: requests a minute from one network address, and requests in progress on the whole server, for one
   *  person and from one address. Most of a request's time is spent waiting for the model. */
  aiRatePerMin: whole("AI_RATE_PER_MIN", 30),
  aiMaxConcurrent: whole("AI_MAX_CONCURRENT", 40),
  aiMaxPerPerson: whole("AI_MAX_PER_PERSON", 3),
  aiMaxPerAddress: whole("AI_MAX_PER_ADDRESS", 12),
  /** threads for engine work; one processor stays free for everything else */
  engineThreads: whole("ENGINE_THREADS", Math.max(1, Math.min(4, availableParallelism() - 1)), 64),
  /** processor time, in seconds, that one request may use, and that one network address may use a minute */
  workSeconds: whole("WORK_SECONDS", 60, 3600),
  workSecondsPerMin: whole("WORK_SECONDS_PER_MIN", 30, 3600),
  /** days that AI questions and answers are kept (a team sets its own, with accounts) */
  aiHistoryDays: whole("AI_HISTORY_DAYS", 30, 3650),
  /** which proxies' X-Forwarded-For to believe for the client IP: "loopback" (nginx on the same VM), a list of
   * addresses/CIDRs and names ("uniquelocal", "cloudflare"), or "true" to trust every hop (only behind a proxy that
   * overwrites the header: otherwise anyone can state any address, and so pass the limits and read /metrics) */
  trustProxy: process.env.TRUST_PROXY ?? "loopback",
  /** lets a monitoring server on another machine read /metrics; empty = only this machine */
  metricsToken: process.env.METRICS_TOKEN ?? "",
  /** one message shown above every page, such as planned work or a move to another address */
  siteNotice: (process.env.SITE_NOTICE ?? "").trim().slice(0, 300),
  /** where "Report a problem" leads: an https:// page or a mailto: address; empty hides it */
  reportUrl: /^(https:\/\/|mailto:)\S+$/.test(process.env.REPORT_URL ?? "") ? process.env.REPORT_URL! : "",
  version: VERSION,
};

/** Settings of earlier versions that are set and no longer do anything, to say so at the start. */
export const ignoredSettings = (): string[] => [
  ...["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "SESSION_TOKEN_CAP", "DAILY_USD_CAP", "ANONYMOUS_AI"].filter((n) => process.env[n]),
  ...(config.gatewayModel && !config.baseUrl ? ["LLM_MODEL"] : []),
];
