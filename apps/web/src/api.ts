// Client for the SystemCraft orchestrator API (contracts in @systemcraft/shared, api.ts). Every call carries x-session-id;
// AI requests, and no others, also carry the person's own API key.
// All failures become ApiError; `offline` marks "the server is not there" (static preview, network down),
// so callers can fall back to in-browser engine features.
import type {
  AdvisorResponse, AiJob, AiRunResponse, AiSpend, KeyTest, Architecture, AuditEntry, DesignSummary, DesignVersion, Member, MeResponse, OrgSettings, Project, Role, SavedDesign, ArchitectRequest, ArchitectResponse, ConstraintsResponse, DraftResponse,
  GroundingCheck, HealthResponse, ReportResponse, ScenarioRequest,
} from "@systemcraft/shared";
import { aiHeaders } from "./aiKey";
import { sessionId } from "./session";

export type { AdvisorResponse, AiRunResponse, ArchitectResponse, ConstraintsResponse, DraftResponse, HealthResponse, ReportResponse };

export class ApiError extends Error {
  constructor(message: string, public status: number, public offline: boolean) {
    super(message);
  }
}

export interface Fixture { id: string; prose: string; expectOk: boolean; why: string; result?: GroundingCheck }
export type GroundingCheckResponse = GroundingCheck;

async function call<T>(path: string, opts: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; timeoutMs?: number; /** what aiHeaders() gives */ ai?: Record<string, string> } = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30_000);
  const headers: Record<string, string> = { "x-session-id": sessionId(), accept: "application/json", ...opts.ai };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  // the timer stays armed until the body has been read, so a response that stalls mid-body still times out
  try {
    let res: Response;
    try {
      res = await fetch(path, {
        method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: ctrl.signal,
      });
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      throw new ApiError(aborted ? "The server did not answer in time." : "The SystemCraft server is unreachable.", 0, !aborted);
    }
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("json")) {
      // Static hosting or a dev proxy with no backend answers with HTML or a bare 502/503/504: that is "no server".
      // Any other non-JSON error (a proxy's 413, 429 or 500 page) is a real error from a server that is there.
      const gone = res.status === 0 || res.status === 404 || res.status >= 502 || res.ok;
      const why = res.status === 413 ? "The design is too large for the server." : res.status === 429 ? "Too many requests: wait a moment and try again." : null;
      throw new ApiError(why ?? (gone ? `The SystemCraft server is unreachable (HTTP ${res.status}).` : `The server answered HTTP ${res.status}.`), res.status, gone && !why);
    }
    let data: unknown = null;
    try { data = await res.json(); } catch (e) {
      if ((e as Error).name === "AbortError") throw new ApiError("The server did not answer in time.", res.status, false);
    }
    if (!res.ok) {
      const msg = data && typeof data === "object" && "error" in data ? String((data as { error: unknown }).error) : `HTTP ${res.status}`;
      // a JSON 404 comes from the server itself (for example an unknown run id), so it is not "offline"
      throw new ApiError(msg, res.status, res.status >= 502);
    }
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

/** a little longer than the server's own limit (240 s), so that no call goes on being paid for after the page gave up */
const AI_TIMEOUT = 250_000;
export interface Invite { id: string; email: string; role: Role; expiresAt: string }
const seg = encodeURIComponent;

/** Run the Architect as a background job, reporting what it is doing. Aborting `signal` stops it on the server too. */
async function architectJob(req: ArchitectRequest, onProgress: (text: string) => void, signal: AbortSignal): Promise<ArchitectResponse> {
  let job = await call<AiJob<ArchitectResponse>>("/api/ai/jobs/architect", { body: req, ai: aiHeaders() });
  const url = `/api/ai/jobs/${seg(job.id)}`;
  let misses = 0;
  while (job.status === "running") {
    if (signal.aborted) { await call(url, { method: "DELETE" }).catch(() => {}); throw new ApiError("Stopped.", 0, false); }
    await new Promise<void>((r) => { const t = setTimeout(r, 600); signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
    // a dropped connection does not end the job, so ask again a few times
    try { job = await call(url); misses = 0; } catch (e) { if (!(e instanceof ApiError) || (e.status > 0 && e.status < 500 && e.status !== 429) || ++misses > 5) throw e; }
    const last = job.progress.at(-1);
    if (last) onProgress(last.text);
  }
  if (job.status !== "done" || !job.result) throw new ApiError(job.error ?? "Stopped.", 0, false);
  return job.result;
}

export const api = {
  health: () => call<HealthResponse>("/api/health", { timeoutMs: 6_000 }),
  advisor: (architecture: Architecture, question: string) =>
    call<AdvisorResponse>("/api/ai/advisor", { body: { architecture, question }, timeoutMs: AI_TIMEOUT, ai: aiHeaders() }),
  report: (architecture: Architecture, options: ScenarioRequest[]) =>
    call<ReportResponse>("/api/ai/report", { body: { architecture, options }, timeoutMs: AI_TIMEOUT }),
  architectJob,
  /** Does this key work with this model? An empty `key` tests the saved one. */
  testKey: (key: string, model: string) => call<KeyTest>("/api/ai/key", { body: {}, timeoutMs: 20_000, ai: aiHeaders({ key, model }) }),
  aiSpend: () => call<AiSpend>("/api/meter", { timeoutMs: 10_000 }),
  me: () => call<MeResponse>("/api/me", { timeoutMs: 10_000 }),
  signOut: (everywhere = false) => call("/auth/logout", { body: { everywhere } }),
  exportMe: () => call<unknown>("/api/me/export", { timeoutMs: 120_000 }),
  deleteMe: (confirm: string) => call("/api/me", { method: "DELETE", body: { confirm } }),
  switchOrg: (id: string) => call("/api/orgs/switch", { body: { id } }),
  acceptInvite: (token: string) => call("/api/invites/accept", { body: { token } }),
  team: () => call<OrgSettings>("/api/org"),
  updateTeam: (body: { name: string; retentionDays: number }) => call("/api/org", { method: "PATCH", body }),
  deleteTeam: (confirm: string) => call("/api/org", { method: "DELETE", body: { confirm } }),
  exportTeam: () => call<unknown>("/api/org/export", { timeoutMs: 120_000 }),
  audit: () => call<{ entries: AuditEntry[] }>("/api/org/audit?limit=200"),
  members: () => call<{ members: Member[]; invites: Invite[] }>("/api/org/members"),
  setRole: (id: string, role: Role) => call(`/api/org/members/${seg(id)}`, { method: "PATCH", body: { role } }),
  removeMember: (id: string) => call(`/api/org/members/${seg(id)}`, { method: "DELETE" }),
  invite: (email: string, role: Role) => call<{ token: string }>("/api/org/invites", { body: { email, role } }),
  withdrawInvite: (id: string) => call(`/api/org/invites/${seg(id)}`, { method: "DELETE" }),
  projects: () => call<{ projects: Project[] }>("/api/projects"),
  createProject: (name: string) => call<Project>("/api/projects", { body: { name } }),
  savedDesigns: () => call<{ designs: DesignSummary[] }>("/api/designs"),
  savedDesign: (id: string, version?: number) => call<SavedDesign>(`/api/designs/${seg(id)}${version ? `?version=${version}` : ""}`),
  createDesign: (body: { projectId: string; name: string; architecture: Architecture; note: string }) => call<DesignSummary>("/api/designs", { body }),
  saveDesign: (id: string, body: { baseVersion: number; architecture: Architecture; note: string }) => call<{ version: number; saved: boolean }>(`/api/designs/${seg(id)}`, { method: "PUT", body }),
  deleteDesign: (id: string) => call(`/api/designs/${seg(id)}`, { method: "DELETE" }),
  versions: (id: string) => call<{ versions: DesignVersion[] }>(`/api/designs/${seg(id)}/versions`),
  constraints: (architecture: Architecture, requirement: string) =>
    call<ConstraintsResponse>("/api/ai/constraints", { body: { architecture, requirement }, timeoutMs: AI_TIMEOUT, ai: aiHeaders() }),
  draft: (requirement: string) => call<DraftResponse>("/api/ai/draft", { body: { requirement }, timeoutMs: AI_TIMEOUT, ai: aiHeaders() }),
  aiRun: (id: string) => call<AiRunResponse>(`/api/ai-runs/${encodeURIComponent(id)}`),
  fixtures: async (): Promise<Fixture[]> => {
    const r = await call<Fixture[] | { fixtures: Fixture[] }>("/api/grounding/fixtures");
    return Array.isArray(r) ? r : r.fixtures ?? [];
  },
  groundingCheck: (prose: string) => call<GroundingCheckResponse>("/api/grounding/check", { body: { prose } }),
};

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** True when the error means "no server": callers then fall back to the in-browser engine. */
export function isOffline(e: unknown): boolean {
  return e instanceof ApiError && e.offline;
}
