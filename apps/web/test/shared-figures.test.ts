// The words and figures the screens share, and the marks in the step ledger.
import { describe, expect, it } from "vitest";
import { clone, runEngine, sampleW1 } from "@systemcraft/engine";
import { fullest, plainNames } from "../src/format";
import { replyRefused } from "../src/panels/ai/Grounding";

describe("the fullest part", () => {
  it("is the same on every screen", () => expect(fullest(runEngine(sampleW1()))?.nodeId).toBe("api1"));
  it("counts an overloaded part first", () => {
    const a = clone(sampleW1());
    a.workload.peakMultiplier = 3;
    expect(fullest(runEngine(a))?.health).toBe("critical");
  });
});
it("messages on screen leave out the ids", () => {
  const r = runEngine(sampleW1());
  expect(plainNames("Booking API (api1) is full.", r.nodes)).toBe("Booking API is full.");
});
describe("the step ledger marks what the gate refused", () => {
  const step = (seq: number, kind: string, data: unknown) => ({ seq, kind, data, at: "2026-12-24T00:00:00Z" });
  it("reads each reply's own check", () => {
    const steps = [step(1, "llm_reply", {}), step(2, "gate", { ok: false }), step(3, "llm_reply", {}), step(4, "gate", { ok: true })] as never;
    expect([0, 1, 2, 3].map((i) => replyRefused(steps, i))).toEqual([true, false, false, false]);
  });
  it("and a draft's reason", () => {
    expect(replyRefused([step(1, "llm_reply", {}), step(2, "draft", { rationaleGate: false })] as never, 0)).toBe(true);
    expect(replyRefused([step(1, "llm_plans", { gate: false })] as never, 0)).toBe(true);
  });
});
