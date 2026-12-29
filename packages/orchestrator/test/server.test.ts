import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { sampleW1, flashSale, runEngine } from "@systemcraft/engine";
import { buildServer } from "../src/server";

const rows: { kind: string; summary: string; payload?: unknown }[] = [];
const traces = {
  kind: "memory" as const,
  async append(r: { kind: string; summary: string; payload?: unknown }) { rows.push({ ...r, at: new Date().toISOString() } as never); },
  async recent(limit: number) { return rows.slice(-limit).map((r, i) => ({ id: String(i), at: "", ...r })); },
  async byAiRun(id: string) { return rows.filter((r) => (r.payload as { aiRunId?: string })?.aiRunId === id).map((r, i) => ({ id: String(i), at: (r as never as { at: string }).at, ...r })); },
};

describe("orchestrator API (no API key → template mode)", () => {
  let app: FastifyInstance;
  beforeAll(async () => { app = await buildServer({ traces, logger: false }); });
  afterAll(async () => { await app.close(); });
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload: payload as Record<string, unknown>, headers: { "x-session-id": "test-session-abc" } });

  it("health reports live AI on, for people with a key, and the model version", async () => {
    const r = (await app.inject("/api/health")).json();
    expect(r).toMatchObject({ ok: true, llm: { mode: "live", keyGoesTo: "api.anthropic.com" }, traceStore: "memory", engineVersion: "engine-2.3.0" });
    expect(r.modelVersion).toMatch(/^m-[0-9a-f]{16}$/);
  });
  it("/healthz checks the Golden sample", async () => {
    const r = await app.inject("/healthz");
    expect(r.statusCode).toBe(200);
    expect(r.json().golden).toMatchObject({ ok: true, totalCost: 322.15, worstLatency: 127.09 });
  });
  it("server engine run equals the browser engine (same code, same digest)", async () => {
    const a = sampleW1();
    const r = await post("/api/engine/run", { architecture: a });
    expect(r.statusCode).toBe(200);
    expect(r.json().resultDigest).toBe(runEngine(a).resultDigest);
  });
  it("scenario route: 3× surge with repair sizing", async () => {
    const r = (await post("/api/scenario", { architecture: sampleW1(), scenario: { label: "3x", steps: [{ kind: "surge", level: 3 }], sizing: "repair" } })).json();
    expect(r.result.monthlyCost.value).toBe(400.01);
  });
  it("advisor answers NoSQL-for-3× with a template and a decision report", async () => {
    const r = (await post("/api/ai/advisor", { architecture: sampleW1(), question: "Should we move the database to NoSQL for a 3× surge?" })).json();
    expect(r.label).toBe("template");
    expect(r.report.options).toHaveLength(2);
    expect(r.report.recommended).toBe(r.report.options[0]);
    expect(r.rendered).toMatch(/\$400\.01/);
    expect(r.rendered).toMatch(/\+\$294\.20/);
    const run = (await app.inject({ url: `/api/ai-runs/${r.aiRunId}`, headers: { "x-session-id": "test-session-abc" } })).json();
    expect(run.steps.map((s: { kind: string }) => s.kind)).toEqual(["question", "llm_unavailable", "answer"]);
    // another session (or no session) cannot read it
    expect((await app.inject({ url: `/api/ai-runs/${r.aiRunId}`, headers: { "x-session-id": "someone-else-123" } })).statusCode).toBe(404);
    expect((await app.inject(`/api/ai-runs/${r.aiRunId}`)).statusCode).toBe(404);
  });
  it("report route builds the comparison in code", async () => {
    const r = (await post("/api/ai/report", { architecture: sampleW1(), options: [
      { label: "Keep", steps: [{ kind: "surge", level: 3 }], sizing: "repair" },
      { label: "Replica", steps: [{ kind: "surge", level: 3 }, { kind: "mutation", id: "set_tier:db1:sql_medium" }, { kind: "mutation", id: "set_replicas:db1:2" }], sizing: "repair" },
    ] })).json();
    expect(r.runs.map((x: { totalCost: number }) => x.totalCost)).toEqual([400.01, 534.65]);
    expect(r.report.rows.find((x: { figure: string }) => x.figure === "total.cost").against[r.report.options[1]]).toEqual({ direction: "up", delta: 134.64 });
  });
  it("architect runs the deterministic proposer (label baseline)", async () => {
    const r = (await post("/api/ai/architect", { architecture: flashSale() })).json();
    expect([r.label, r.result.verdict, r.result.candidatesChecked, r.result.bestResult.monthlyCost.value]).toEqual(["baseline", "FEASIBLE", 11, 1478.08]);
  });
  it("draft works with no LLM (template)", async () => {
    const r = (await post("/api/ai/draft", { requirement: "Flash-sale checkout: 2,000 RPS normally, 10× peaks, $3,000/month." })).json();
    expect(r.label).toBe("template");
    expect(r.template).toBe("web");
    expect(r.form.filter((f: { assumed: boolean }) => !f.assumed).map((f: { field: string }) => f.field)).toEqual(["rps", "peakMultiplier", "budget"]);
  });
  it("constraints route reads the usual rules by code without an LLM, each with the sentence it comes from", async () => {
    expect((await post("/api/ai/constraints", { architecture: sampleW1(), requirement: "tenant data must be strongly consistent" })).json()).toMatchObject({ label: "template", notice: { code: "no_key" }, suggestions: [{ kind: "require_strong_consistency", node: "db1", reasonRendered: "\"tenant data must be strongly consistent\"" }] });
    expect((await post("/api/ai/constraints", { architecture: sampleW1(), requirement: "make it nice" })).json()).toMatchObject({ label: "template", suggestions: [] });
  });
  it("grounding fixtures all behave as expected", async () => {
    const r = (await app.inject("/api/grounding/fixtures")).json() as { expectOk: boolean; result: { ok: boolean } }[];
    expect(r.every((f) => f.expectOk === f.result.ok)).toBe(true);
  });
  it("rejects bad input", async () => {
    expect((await post("/api/engine/run", {})).statusCode).toBe(400);
    expect((await post("/api/ai/advisor", { architecture: sampleW1() })).statusCode).toBe(400);
    expect((await app.inject("/api/ai-runs/nope")).statusCode).toBe(400);
  });
});
