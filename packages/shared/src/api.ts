// HTTP contracts between the orchestrator (server) and the web app. Every number shown comes from the engine;
// AI prose arrives as Markdown with tokens, already checked by the grounding gate, plus a rendered copy.
import type { Architecture, ArchitectResult, EngineResult, Health, PeakProvisioning, QualConstraint, ValidationIssue, Verdict } from "./index";

export type AiLabel = "llm" | "template" | "baseline";

export interface Usage { inputTokens: number; outputTokens: number; usd: number }

/** Why an answer, or part of it, came from code instead of the model. `message` is written for the person who asked. */
export interface AiNotice {
  code: "no_key" | "paused" | "key_refused" | "no_credit" | "limit" | "rate_limit" | "model" | "unreachable" | "failed";
  message: string;
}
/** POST /api/ai/key */
export type KeyTest = { ok: true } | { ok: false; notice: AiNotice };
/** GET /api/meter: what the caller's own AI requests have cost today (UTC) */
export interface AiSpend { today: Usage; ledger: "memory" | "file" | "database" | "unavailable" }
export interface AiModel { id: string; name: string; inputUsdPerMTok: number; outputUsdPerMTok: number }

export interface GroundingReport {
  ok: boolean;
  attempts: number;
  /** violations of the last rejected attempt (empty when the first attempt passed) */
  violations: { rule: string; token: string }[];
}

/** One token the prose may use, resolved by code. */
export interface TokenRef {
  kind: "figure" | "comparison" | "node" | "verdict" | "mutation";
  run?: string;
  figure?: string;
  value?: number | null;
  unit?: string;
  state?: string;
  /** what the token renders as */
  text: string;
}

export interface AnswerRun {
  alias: string;
  label: string;
  runId: string;
  runHash: string;
  verdict: Verdict;
  mutations: string[];
  totalCost: number | null;
  totalCostAlways: number | null;
  worstLatency: number | null;
  worstLatencyState: string;
  failedChecks: string[];
}

export interface ReportRow {
  figure: string;
  label: string;
  values: Record<string, { value: number | null; unit: string; state: string }>;
  against: Record<string, { direction: "up" | "down" | "same" | "n/a"; delta: number | null }>;
}

export interface DecisionReport {
  /** that costs are estimates, whose prices they use, and what they leave out */
  basis: string;
  options: string[];
  labels: Record<string, string>;
  verdicts: Record<string, Verdict>;
  recommended: string | null;
  rows: ReportRow[];
  profiles: Record<string, { node: string; label?: string; type: string; attributes: Record<string, string> }[]>;
  limiting: Record<string, string | null>;
}

export type ScenarioStep =
  /** sets the peak to `level` × normal traffic: any number from 1 to 1000 (the buttons offer 3, 5 and 10) */
  | { kind: "surge"; level: number }
  | { kind: "mutation"; id: string }
  | { kind: "scale"; node: string; direction: "vertical" | "horizontal" | "cheapest" }
  | { kind: "billing"; mode: PeakProvisioning }
  | { kind: "transfer"; on: boolean };

export interface ScenarioRequest { label: string; steps: ScenarioStep[]; sizing: "none" | "repair" | "optimise" }

export interface AdvisorResponse {
  aiRunId: string;
  label: AiLabel;
  markdown: string;
  rendered: string;
  tokens: Record<string, TokenRef>;
  runs: AnswerRun[];
  report?: DecisionReport;
  grounding: GroundingReport;
  usage?: Usage;
  notice?: AiNotice;
}

export interface ReportResponse {
  aiRunId: string;
  label: AiLabel;
  report: DecisionReport;
  runs: AnswerRun[];
  rendered: string;
  grounding: GroundingReport;
}

export interface ArchitectRequest {
  architecture: Architecture;
  constraints?: QualConstraint[];
  assumptions?: { cacheHitRatio?: boolean; completionWindow?: boolean };
  requirement?: string;
  /** rules read in the requirement that the user removed, as "kind:node" */
  skipRules?: string[];
}

export interface ArchitectResponse {
  aiRunId: string;
  label: AiLabel;
  result: ArchitectResult;
  rendered: string;
  grounding: GroundingReport;
  notice?: AiNotice;
}

export interface ConstraintSuggestion extends QualConstraint { reasonRendered?: string }
export interface ConstraintsResponse { label: AiLabel; suggestions: ConstraintSuggestion[]; notice?: AiNotice }

export interface DraftFormField { field: string; value: number | null; quote?: string; assumed: boolean }

export interface DraftResponse {
  aiRunId: string;
  label: AiLabel;
  template?: "web" | "queue";
  form: DraftFormField[];
  architecture: Architecture;
  result: EngineResult;
  sizerClaim: string;
  rationale: string;
  diagnostics: ValidationIssue[];
  /** set when sizing alone could not meet the stated limits and the deterministic Architect took over */
  handoff?: { candidates: number; changes: string[]; verdict: "FEASIBLE" | "INFEASIBLE"; limiting: string | null } | null;
  notice?: AiNotice;
}

export interface AiRunStep { seq: number; kind: string; at: string; data: unknown }
export interface AiRunResponse { id: string; kind: string; steps: AiRunStep[] }

export interface HealthResponse {
  ok: boolean;
  version: string;
  engineVersion: string;
  modelVersion: string;
  /** off: live AI is paused for everyone. The first model is the default. keyGoesTo: the host that receives people's keys */
  llm: { mode: "live" | "off"; models: AiModel[]; keyGoesTo: string };
  traceStore: "postgres" | "file" | "memory";
  /** a message from whoever runs this site, shown above every page */
  notice?: string;
  /** where "Report a problem" leads */
  reportUrl?: string;
  /** only on /healthz: the Golden sample W1 run inside the server */
  golden?: GoldenSelfCheck;
}

export interface GoldenSelfCheck {
  ok: boolean;
  verdict: Verdict;
  totalCost: number | null;
  worstLatency: number | null;
  expected: { verdict: Verdict; totalCost: number; worstLatency: number };
}

export type { Health };

// ---------------- accounts, teams and saved designs (only when the server has them switched on) ----------------

/** viewer: reads. editor: also changes designs and uses the AI. owner: also manages the team. */
export type Role = "owner" | "editor" | "viewer";
export interface OrgInfo { id: string; name: string; role: Role }
export interface MeResponse {
  /** false: this server has no accounts, and everything works without signing in */
  accounts: boolean;
  user?: { id: string; name: string; email: string };
  org?: OrgInfo;
  orgs?: OrgInfo[];
}
export interface Member { userId: string; name: string; email: string; role: Role }
export interface Project { id: string; name: string; designs: number }
export interface VersionSummary { runId: string; verdict: Verdict; monthlyCost: number | null; latencyMs: number | null; profile: string; modelVersion: string; components: number }
export interface DesignSummary { id: string; projectId: string; name: string; version: number; updatedAt: string; updatedBy: string; summary: VersionSummary; /** the same design with today's prices and formulas, when those changed after it was saved */ now?: VersionSummary }
export interface SavedDesign extends DesignSummary { shownVersion: number; architecture: Architecture }
export interface DesignVersion { n: number; hash: string; note: string; at: string; by: string; summary: VersionSummary }
export interface AuditEntry { at: string; actor: string; action: string; target: string }
export interface OrgSettings { id: string; name: string; retentionDays: number }

/** A long AI request that runs in the background. */
export interface AiJob<T = unknown> {
  id: string;
  status: "running" | "done" | "failed" | "cancelled";
  /** what it has done so far, oldest first */
  progress: { at: string; text: string }[];
  result?: T;
  error?: string;
}
