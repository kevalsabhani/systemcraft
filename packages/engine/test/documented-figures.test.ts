// The figures the documents quote are what this build shows. The confidence share depends on the run hash
// and the model version, so a new model version can move it: then update the documents.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { confidence, flashSale, designsTried, runArchitect, runEngine, runSteps, sampleW1, surgeScenario } from "../src/index";

const read = (f: string) => readFileSync(new URL(`../../../${f}`, import.meta.url), "utf8");
const doc = read("docs/RELIABILITY.md");

describe("the documents quote the engine", () => {
  it("the flash sale's best design's confidence as the Summary shows it", async () => {
    const share = Math.round(confidence((await runArchitect(flashSale())).best!)!.passPct / 5) * 5;
    expect(doc).toContain(`≈${share}% likely to hold, as the API`);
  });
  it("Sample 1's confidence as the Summary shows it", () => {
    const share = Math.round(confidence(sampleW1())!.passPct / 5) * 5; // shown to the nearest 5%
    // every place that quotes it
    expect([...doc.matchAll(/≈(\d+)% likely to hold if capacity/g)].map((m) => Number(m[1]))).toEqual([share]);
    expect(doc).toContain(`≈${share}% likely`);
  });
  it("Sample 1's cost and latency", () => {
    const r = runEngine(sampleW1());
    for (const t of [`$${r.monthlyCost.value}`, `${r.latency.mean.value} ms`]) expect(doc).toContain(t);
  });
  it("the 3× surge, resized", () => {
    const cost = surgeScenario(sampleW1(), 3).scaled.result.monthlyCost.value as number;
    expect(doc).toContain(`3× surge resized $${cost.toFixed(2)} (+$${(cost - 322.15).toFixed(2)})`);
  });
  it("the swap to NoSQL at 3×, resized", () => {
    const r = runEngine(runSteps(sampleW1(), [{ kind: "surge", level: 3 }, { kind: "mutation", id: "swap_type:db1:nosql_db" }], "optimise").arch);
    expect(doc).toContain(`NoSQL at 3× $${r.monthlyCost.value}`);
  });
  it("the results of the eval report and of the edit-speed check", () => {
    const report = read("eval/REPORT.md"), speed = JSON.parse(read("eval/EDIT-SPEED.json"));
    const got = (row: string) => report.split("\n").find((l) => l.startsWith(`| ${row}`))!.split("|")[3].trim().replace(" of ", "/");
    expect(doc).toContain(`Golden fixtures ${got("Golden cases")}, grounded answers ${got("Advisor answers grounded")}.`);
    expect(doc).toContain("p95 inside the 100 ms target");
    expect(speed.p95_ms).toBeLessThan(speed.target_p95_ms); // the stated target: a busy machine may miss usual 20 ms
    expect(speed.measured).toBe(speed.changes);
  });
  it("the flash-sale Architect run: its candidates, its best design and that design's busiest part", async () => {
    const r = await runArchitect(flashSale());
    const busiest = Math.max(...r.bestResult!.nodes.map((n) => (n.utilisationSync?.value as number | undefined) ?? 0));
    expect(doc).toContain(`${designsTried(r.ledger)} designs sized`);
    expect(doc).toContain(`$${(r.bestResult!.monthlyCost.value as number).toLocaleString("en-US")}`);
    expect(doc).toContain(`the API at ${Math.round(busiest)}%`);
  });
});
