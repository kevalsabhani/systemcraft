// costBreakdown's remainder for a short list (the interface shows the top parts and one "more" line): engine-computed,
// exact to the cent, so the interface does no arithmetic of its own.
import { describe, it, expect } from "vitest";
import { costBreakdown, runEngine, generated50, sampleW1 } from "../src";

describe("costBreakdown rest", () => {
  it("is the parts beyond the top rows plus other costs, and the shown rows plus rest add up to the total", () => {
    const r = runEngine(generated50());
    const b = costBreakdown(r, { top: 4 });
    expect(b.rest.parts).toBe(b.rows.length - 4);
    const shown = b.rows.slice(0, 4).reduce((s, x) => s + x.cost, 0);
    expect(Math.round((shown + b.rest.cost) * 100) / 100).toBe(b.total);
  });
  it("without top, rest is just the other costs", () => {
    const b = costBreakdown(runEngine(sampleW1()));
    expect(b.rest).toEqual({ parts: 0, cost: b.other.cost, sharePct: b.other.sharePct });
  });
});
