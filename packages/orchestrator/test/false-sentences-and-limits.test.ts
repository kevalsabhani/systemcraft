// False sentences built from real figures, limits that must be numbers, and work that
// counts for what it costs. No LLM key: template mode.
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ScenarioStep } from "@systemcraft/shared";
import { runSteps, sampleW1 } from "@systemcraft/engine";
import { gateExample } from "../src/gate-example";
import { checkGate } from "../src/grounding";
import { RateLimiter } from "../src/server";
import { compareTokens, Workspace } from "../src/workspace";

function surge() {
  const ws = new Workspace(sampleW1());
  const add = (label: string, steps: ScenarioStep[], sizing: "none" | "optimise") => { const r = runSteps(ws.base, steps, sizing), a = ws.alias(); ws.addRun(a, label, r.arch, r.mutations); return a; };
  const u = add("The current design at a 3× surge, not resized", [{ kind: "surge", level: 3 }], "none");
  const a = add("Keep the design, sized for the 3× surge", [{ kind: "surge", level: 3 }], "optimise");
  const b = add("Swap Bookings database to NoSQL Database, sized for the 3× surge", [{ kind: "surge", level: 3 }, { kind: "mutation", id: "swap_type:db1:nosql_db" }], "optimise");
  const h = (run: string, figure: string) => `{{${ws.figureHandle(run, figure)}}}`;
  return { ws, u, a, b, h, cmp: `{{${compareTokens(ws, a, b).rows.find((r) => r.figure === "total.cost")!.handle}}}` };
}
const { ws, u, a, b, h, cmp } = surge();
const ok = (text: string) => checkGate(text, ws.gateCtx(), ws.base).ok;
const A = h(a, "total.cost"), BASE = h("base", "total.cost"), DB = h(a, "node.db1.utilisation"), ALWAYS = h(a, "total.cost.always");

describe("false sentences that hold only real figures", () => {
  it.each([
    `The Booking API runs at ${DB}.`, `At the surge, {{node:db1}} is overloaded in every design.`, `You do not need to change anything for the surge.`,
    `At the surge the design costs ${BASE}.`, `If capacity is only added at peaks, the total is ${ALWAYS}.`, `Moving to NoSQL shaves ${cmp} off the bill.`,
    `The move to DynamoDB needs no migration and no code changes.`, `Both options break the budget.`, `{{verdict:${a}}}: the design fails.`,
  ])("refuses: %s", (s) => expect(ok(s)).toBe(false));
  it.each([
    `Today it costs ${BASE}; at the surge it costs ${A}.`, `At the surge the total is ${A}.`, `Kept on all month, the total is ${ALWAYS}.`, `{{node:db1}} runs at ${DB}.`,
    `Under the surge, {{node:db1}} is overloaded unless it is resized.`, `{{verdict:${u}}}: the design fails at the surge.`, `Choose DynamoDB if you expect unpredictable, spiky growth.`,
    `Plan for ${ALWAYS} rather than that total: it counts the extra copies only while a peak lasts.`, `Moving to NoSQL adds ${cmp} to the bill.`,
  ])("lets through: %s", (s) => expect(ok(s)).toBe(true));
  const { gate, arch } = gateExample();
  it.each(["{{node:db1}} is overloaded.", "The design breaks the budget.", "The cache is {{f3}} full.", "{{f3}} of requests fail.", "{{f3}} of the budget is used.", "Every customer pays {{f1}}.", "The best case latency is {{f2}}.", "Compute costs {{f1}}.", "It satisfies the feasibility test."])("the grounding check refuses: %s", (s) => expect(checkGate(s, gate, arch).ok).toBe(false));
});

describe("limits", () => {
  it("a request can count for more than one, and never for more than a full minute's worth", () => {
    let t = 0;
    const l = new RateLimiter(20, () => t);
    expect([l.take("x", 10), l.take("x", 10), l.take("x", 1), l.take("y", 500)]).toEqual([true, true, false, true]);
    t = 30_000; // half a minute gives half back
    expect([l.take("x", 10), l.take("x", 1)]).toEqual([true, false]);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
  it.each([["LLM_INPUT_USD_PER_MTOK", "three"], ["LLM_OUTPUT_USD_PER_MTOK", "-5"], ["LIVE_AI", "of"], ["PORT", "80.5"], ["AI_RATE_PER_MIN", "0"]])("%s=%s stops the start instead of switching the limit off", async (name, value) => {
    vi.resetModules(); vi.stubEnv(name, value);
    await expect(import("../src/config")).rejects.toThrow(name);
  });
});
