// The Prove it worksheet re-checks the engine's figures with plain arithmetic. On every sample, at its own peak and
// under 3× and 10× surges, no re-checked figure may differ from the engine.
import { describe, expect, it } from "vitest";
import { runEngine, SAMPLES, surge, surgeScenario } from "@systemcraft/engine";
import { buildProof } from "../src/proveit";

describe("Prove it worksheet", () => {
  for (const s of SAMPLES) {
    for (const k of [0, 3, 10]) {
      it(`${s.label}${k ? ` at ${k}×` : ""}: every re-checked figure matches`, () => {
        const a = k ? surge(s.build(), k) : s.build();
        const p = buildProof(a, runEngine(a));
        const bad = p.groups.flatMap((g) => g.lines.filter((l) => l.ok === false).map((l) => `${g.title}: ${l.label}`));
        expect(bad).toEqual([]);
        expect(p.checked).toBeGreaterThan(10);
      });
    }
  }
  it("a resized design at another peak (sum of rounded parts) is not flagged", () => {
    // reviewer repro: W1, stress 10×, Apply fix, then peak 5× gave 1 + 37.39 + 1.67 + 9.38 = 49.44 against 49.43
    const fixed = surgeScenario(SAMPLES[0].build(), 10).scaled.architecture;
    const a = { ...fixed, workload: { ...fixed.workload, peakMultiplier: 5 } };
    const p = buildProof(a, runEngine(a));
    expect(p.groups.flatMap((g) => g.lines.filter((l) => l.ok === false).map((l) => `${g.title}: ${l.label}`))).toEqual([]);
  });

  it("resized designs across traffic levels never show a false mismatch", () => {
    for (const s of SAMPLES) {
      for (const size of [3, 10]) {
        const fixed = surgeScenario(s.build(), size).scaled.architecture;
        for (const k of [1, 1.5, 2, 4, 5, 7, 9]) {
          const a = { ...fixed, workload: { ...fixed.workload, peakMultiplier: k } };
          const p = buildProof(a, runEngine(a));
          const bad = p.groups.flatMap((g) => g.lines.filter((l) => l.ok === false).map((l) => `${s.id} sized ${size}× at ${k}×: ${g.title}: ${l.label}`));
          expect(bad).toEqual([]);
        }
      }
    }
  });

  it("inputs are not counted as re-checked figures", () => {
    const a = SAMPLES[0].build();
    const wl = buildProof(a, runEngine(a)).groups[0].lines;
    for (const l of wl) expect(l.input).toBe(true);
  });

  it("W1 checks every figure, including the $322.15 total", () => {
    const a = SAMPLES[0].build();
    const p = buildProof(a, runEngine(a));
    expect(p.documented).toBe(0);
    const total = p.groups.find((g) => g.title === "Totals")!.lines[0];
    expect(total.ok).toBe(true);
    expect(total.value).toBe("$322.15/mo");
  });
});
