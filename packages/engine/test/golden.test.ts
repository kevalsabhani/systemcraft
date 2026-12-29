import { describe, it, expect } from "vitest";
import { GOLDEN } from "../../../eval/golden/cases";
import { EXTRA } from "../../../eval/golden/extra";
import { checkGolden } from "../../../eval/golden/check";

describe("golden fixtures (worked by hand)", () => {
  it("every figure the report prints for a case is compared", () => {
    const loose = [...GOLDEN, ...EXTRA].filter((g) => g.expect.verdict !== "INVALID" && (!g.expect.verdict || g.expect.cost === undefined || (g.expect.worst === undefined && !g.expect.worstState)));
    expect(loose.map((g) => g.id)).toEqual([]);
  });
  for (const g of [...GOLDEN, ...EXTRA]) {
    it(`${g.id}: ${g.title}`, () => {
      expect(checkGolden(g, g.run())).toEqual([]);
    });
  }
  it("every figure carries an id, a unit and provenance", () => {
    const r = GOLDEN[0].run();
    for (const [id, f] of Object.entries(r.figures)) {
      expect(f.id).toBe(id);
      expect(f.unit).toBeTruthy();
      expect(f.runId).toBe(r.runId);
    }
    expect(r.figures["node.db1.cost.instances"].source).toMatch(/sql\.small/);
  });
});
