// The format of design files: newer files and unknown settings are named in plain words, and everything written says its format.
import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, newerFormat, stamped, unknownSettings } from "@systemcraft/knowledge";
import { EXAMPLES, SAMPLES, clone, computeRunHash, templateDraft, runEngine, sampleW1 } from "../src";

const wild = (a: object) => a as Record<string, any>;
describe("schemaVersion", () => {
  it("a design from a newer version is refused with the reason, before anything else is judged", () => {
    const r = runEngine({ ...sampleW1(), schemaVersion: SCHEMA_VERSION + 1 });
    expect(r.verdict).toBe("INVALID"); expect(r.issues.map((i) => i.code)).toEqual(["NEWER_DESIGN"]);
    expect(r.issues[0].message).toBe(`This design was saved by a newer version of SystemCraft (format ${SCHEMA_VERSION + 1}; this version reads up to format ${SCHEMA_VERSION}). Open it in that version, or update this one.`);
  });
  it("a design without one, or with another tool's, is read as before", () => {
    for (const v of [undefined, "1", "2.0", 0, 1, null]) expect(newerFormat({ schemaVersion: v })).toBeNull();
    const a = sampleW1();
    expect(runEngine(stamped(a)).monthlyCost.value).toBe(322.15); expect(computeRunHash(stamped(a))).toBe(computeRunHash(a));
    expect(stamped(a).schemaVersion).toBe(SCHEMA_VERSION); expect(a.schemaVersion).toBeUndefined();
  });
});

describe("unknown settings", () => {
  it("are named with their place, and change no figure", () => {
    const a = clone(sampleW1()), b = wild(a);
    b.tps = 5; b.workload.rsp = 9; b.constraints.budget = 1; b.nodes[0].colour = "red"; b.nodes[0].config.cacheHitratio = 0.9; b.edges[0].weigth = 2;
    const id = a.nodes[0].id, e = a.edges[0];
    expect(unknownSettings(a).sort()).toEqual(["constraints.budget", "tps", `${id}.colour`, `${id}.config.cacheHitratio`, `${e.from}→${e.to}.weigth`, "workload.rsp"].sort());
    const r = runEngine(a), i = r.issues.find((x) => x.code === "UNKNOWN_SETTING")!;
    expect(r.monthlyCost.value).toBe(322.15); expect(i.severity).toBe("warning"); expect(i.message).toContain("does not know 6 settings"); expect(i.message).toMatch(/and more\.$/);
  });
  it("one is told in the singular, and a long or odd name cannot fill the page", () => {
    const a = wild(clone(sampleW1())); a["x".repeat(500)] = 1; a.workload.gone = undefined;
    const m = runEngine(a as never).issues.find((x) => x.code === "UNKNOWN_SETTING")!.message;
    expect(m).toContain("does not know a setting"); expect(m.length).toBeLessThan(200);
  });
  it("nothing this version makes has one", () => {
    const made = [...SAMPLES.map((s) => s.build()), ...EXAMPLES.map((e) => e.build()), templateDraft("An online shop with 2,000 requests a second, payments and search, $3,000 a month").architecture];
    for (const a of made) expect(unknownSettings(a)).toEqual([]);
  });
});
