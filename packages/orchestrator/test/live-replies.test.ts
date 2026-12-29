import { beforeAll, describe, expect, it } from "vitest";
import { runSteps, sampleW1 } from "@systemcraft/engine";
import { plainPercentiles } from "../src/advisor";
import { checkGate } from "../src/grounding";
import { Workspace, compareTokens } from "../src/workspace";

// Sentences a real model wrote on 24 December 2026, with what the gate should have said to each.
let ws: Workspace;
const fig = (id: string, run = "base") => `{{${ws.figureHandle(run, id)}}}`;
const MEDIAN = () => fig("confidence.repair_cost.p50"), HIGH = () => fig("confidence.repair_cost.p90");
const rules = (text: string) => checkGate(text, ws.gateCtx(), sampleW1()).violations.map((v) => `${v.rule} ${v.token}`);
const costDiff = () => `{{${compareTokens(ws, "a", "b").rows.find((r) => r.figure === "total.cost")!.handle}}}`;

beforeAll(async () => {
  ws = await Workspace.open(sampleW1());
const surge = { kind: "surge", level: 3 } as const;
  for (const [alias, label, steps] of [["a", "3× surge", [surge]], ["b", "3× surge on NoSQL", [surge, { kind: "mutation", id: "swap_type:db1:nosql_db" }]]] as const) {
    const r = runSteps(sampleW1(), steps as never, "optimise");
    expect(r.error).toBeUndefined();
    await ws.run(alias, label, r.arch, r.mutations);
  }
});

describe("the bill after a repair is the whole bill", () => {
  it("is refused as an amount on top of today's", () => {
    for (const s of [
      `Keeping the design passing would cost ${MEDIAN()} at the median and ${HIGH()} at the high end, which is a repair cost on top of today's bill.`,
      `On top of the current cost, keeping it passing takes ${MEDIAN()}.`,
      `Keeping it passing would cost ${MEDIAN()} a month. That is in addition to today's bill.`,
      `Keeping it passing adds ${MEDIAN()} a month.`,
      `Keeping it passing would cost ${MEDIAN()} more.`,
      `Keeping it passing would mean an extra cost of ${MEDIAN()}.`,
      `The bill goes up by ${MEDIAN()} to keep it passing.`,
      `Staying safe takes ${MEDIAN()}, on top of what you pay today.`,
      `Plus ${MEDIAN()} to keep it passing.`,
      `Keeping it passing costs ${MEDIAN()} besides today's bill.`,
      `A one-off repair of ${MEDIAN()} fixes it.`,
    ]) expect(rules(s).join(), s).toMatch(/MEANING/);
  });
  it("is refused under a name that is not its own", () => {
    for (const s of [`It would cost ${HIGH()} in the worst typical case.`, `It would cost ${HIGH()} at most.`, `At worst it costs ${HIGH()}.`, `It never costs more than ${HIGH()}.`, `It would cost ${HIGH()} at the median.`, `It would cost ${MEDIAN()} at the high end.`, `The median bill is ${HIGH()}.`])
      expect(rules(s).join(), s).toMatch(/MEANING/);
  });
  it("passes as the total it is", () => {
    for (const s of [
      `Keeping the design passing would cost about ${MEDIAN()} at the median and ${HIGH()} at the high end.`,
      `The whole bill would become ${MEDIAN()} a month, more than today's ${fig("total.cost")}.`,
      `That ${MEDIAN()} is the whole bill, not an amount on top of today's bill.`,
      `The median bill is ${MEDIAN()}.`,
      `With extra capacity the bill would be ${MEDIAN()}.`,
    ]) expect(rules(s), s).toEqual([]);
  });
});

describe("a percentile is a number too", () => {
  it("is refused when the model types it", () => {
    for (const s of [`It would cost ${fig("total.cost")} at the p90 level.`, "The p90 is fine.", "The 90th percentile is fine.", "The p50 is fine."]) expect(rules(s), s).not.toEqual([]);
  });
  it("becomes plain words beside the figure it names, and only there", () => {
    const plain = (s: string) => plainPercentiles(ws.handles, s);
    for (const p of ["at the ninetieth percentile", "at the p90 level", "at p90", "at the 90th percentile"]) {
      expect(plain(`It costs ${HIGH()} ${p}.`)).toBe(`It costs ${HIGH()} at the high end.`);
      expect(rules(plain(`It costs ${MEDIAN()} ${p}.`)), p).not.toEqual([]);
    }
    expect(plain(`It costs ${MEDIAN()} at the p50.`)).toBe(`It costs ${MEDIAN()} at the median.`);
    expect(plain(`It costs ${fig("total.cost")} at the p90.`)).toContain("p90");
  });
});

describe("true sentences the gate used to refuse", () => {
  it("lets a figure stand between 'at' and 'maximum utilisation'", () => {
    const max = fig("check.capacity.max_utilisation");
    expect(rules(`{{node:api1}} and {{node:db1}} both show a warning at ${max} maximum utilisation.`)).toEqual([]);
    for (const s of ["The API runs at maximum utilisation.", "The API runs at     maximum utilisation.", `The API runs at ${fig("total.cost")} maximum utilisation.`]) expect(rules(s), s).not.toEqual([]);
  });
  it("reads a list of parts and their costs as a list", () => {
    const cost = (id: string) => fig(`node.${id}.cost`);
    expect(rules(`Next come {{node:db1}} at ${cost("db1")}, {{node:lb1}} at ${cost("lb1")} and {{node:cache1}} at ${cost("cache1")}.`)).toEqual([]);
    expect(rules(`At ${cost("db1")}, {{node:lb1}} is the next one.`).join()).toMatch(/MEANING/);
    expect(rules(`Next come {{node:lb1}} at ${cost("db1")}, {{node:cache1}} at ${cost("cache1")}.`).join()).toMatch(/MEANING/);
  });
  it("lets the cheaper option be named once its difference has been cited", () => {
    const cited = `NoSQL costs more: total cost rises by ${costDiff()}. `;
    expect(rules(`${cited}The relational option is cheaper, but plan that extra capacity margin.`)).toEqual([]);
    expect(rules("The relational option is cheaper.").join()).toMatch(/MEANING/);
    expect(rules(`${cited}The NoSQL option is cheaper.`).join()).toMatch(/MEANING/);
    expect(rules(`${cited}The relational option is cheaper than the cache.`).join()).toMatch(/MEANING/);
  });
});

// From a live run: the gate refused these at the first try, and each is true.
describe("true sentences of the second live run", () => {
  const util = () => fig("confidence.at_risk_util");
  it("lets a kind of part cost more when the difference is cited in the next sentence", () => {
    expect(rules(`NoSQL costs more. It is dearer than run a by ${costDiff()}, and it gives up strong consistency.`)).toEqual([]);
    // the other way round, without the difference, or of another part it stays refused
    expect(rules(`NoSQL costs less. The totals differ by ${costDiff()}.`)).not.toEqual([]);
    expect(rules("NoSQL costs more. It gives up strong consistency.")).not.toEqual([]);
    expect(rules(`A queue costs more. The totals differ by ${costDiff()}.`)).not.toEqual([]);
  });
  it("lets a text point back at the parts it has named, and only at that many", () => {
    const named = `{{node:api1}} and {{node:db1}} are the parts at risk. Each runs at ${util()} utilisation.`;
    expect(rules(`${named} I would add capacity to those two components before relying on this design.`)).toEqual([]);
    for (const s of [`${named} I would add capacity to those three parts.`, "I would add capacity to those two parts.", `{{node:api1}} is at risk. I would add capacity to those two parts.`, `${named} Run those two parts per zone.`]) expect(rules(s), s).not.toEqual([]);
  });
  it("lets how full a part is be called its load, and not the traffic", () => {
    expect(rules(`The Booking API and the Bookings database are both at risk, at a load of ${util()}.`)).toEqual([]);
    for (const s of [`The traffic is ${util()}.`, `It was sized for load of ${util()}.`, `They run at a load of ${fig("total.cost")}.`]) expect(rules(s), s).not.toEqual([]);
  });
});
