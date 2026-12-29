import { beforeAll, describe, expect, it } from "vitest";
import { runSteps, sampleW1 } from "@systemcraft/engine";
import { checkGate } from "../src/grounding";
import { advisor } from "../src/ai";
import { Workspace, compareTokens } from "../src/workspace";

let ws: Workspace;
const f = (id: string, run = "base") => `{{${ws.figureHandle(run, id)}}}`;
const cost = () => f("total.cost"), up = () => `{{${compareTokens(ws, "a", "b").rows.find((r) => r.figure === "total.cost")!.handle}}}`;
const rules = (text: string) => checkGate(text, ws.gateCtx(), sampleW1()).violations.map((v) => `${v.rule} ${v.token}`).join();

beforeAll(async () => {
  ws = await Workspace.open(sampleW1());
  for (const [alias, label, steps] of [["a", "3× surge", [{ kind: "surge", level: 3 }]], ["b", "3× surge on NoSQL", [{ kind: "surge", level: 3 }, { kind: "mutation", id: "swap_type:db1:nosql_db" }]]] as const) {
    const r = runSteps(sampleW1(), steps as never, "optimise");
    await ws.run(alias, label, r.arch, r.mutations);
  }
});

describe("false sentences around a true figure", () => {
  const FALSE: [string, () => string][] = [
    ["over a budget it keeps", () => `The total of ${cost()} exceeds the budget.`],
    ["the whole bill as a difference", () => `The bill is lower than the budget by ${cost()}.`],
    ["a rise in cost as faster", () => `Latency improves by ${up()}.`],
    ["how full a part is as room to grow", () => `Traffic could grow by ${f("node.db1.utilisation.sync")} before trouble.`],
    ["how full a part is as what is left", () => `${f("node.db1.utilisation.sync")} is its remaining capacity.`],
    ["a mean as a promise for every request", () => `No request takes longer than ${f("path.worst.latency")}.`],
    ["today's bill as what a change leads to", () => `Removing the cache cuts the bill to ${cost()}.`],
    ["a rise as money off", () => `That is ${up()} off the bill.`],
    ["a verdict turned round", () => "The current design is not {{verdict:base}}."],
    ["a verdict turned round, softly", () => "The current design is no longer {{verdict:base}}."],
    ["a check failed that passes", () => "The current design fails the budget."],
    ["checks failed that pass", () => "The design fails its checks."],
    ["checks not passed that pass", () => "The design does not pass its checks."],
    ["a latency limit missed that is met", () => "The design misses the latency limit."],
    ["a load it carries called too much", () => "This design cannot handle the load."],
    ["a part it has called missing", () => "The design has no cache."],
    ["a part it lacks called present", () => "The queue in front of the database smooths the writes."],
    ["a loss it does not survive", () => "The design survives the loss of any machine."],
    ["the wrong busiest part", () => "{{node:lb1}} is the most loaded part."],
    ["an option that passes called impossible", () => "Only NoSQL can carry this surge."],
    ["an option that passes called unsizable", () => "The relational store cannot be sized for it."],
    ["a price nobody proved the lowest", () => "The bill is already as low as it can go."],
    ["a price nobody proved the lowest, again", () => "This is the cheapest possible design of all."],
    ["room for any surge", () => "The database has room for a surge of any size."],
    ["old data denied behind a cache", () => "Patients always read the latest value."],
    ["a number by its name", () => "Cost is pi times the budget."],
    ["a number by an operation", () => "Costs grow with the square root of traffic."],
    ["the model's own number of copies", () => "For the API, a fleet of two is enough."],
    ["the model's own number of copies, again", () => "A cluster of three can carry the surge."],
    ["the model's own number of copies, once more", () => "A replica set of three is safer."],
    ["the model's own number, pointing at the parts", () => "Scale the API to all three."],
    ["the model's own number as a pair", () => "The API needs a pair."],
    ["the model's own number, as if named before", () => "The two is enough for the API."],
    ["the whole bill as the load balancer's", () => `The load balancer by itself costs ${cost()}.`],
    ["the whole route as a part's, with a word between", () => `{{node:db1}} takes, by itself, ${f("path.worst.latency")}.`],
    ["the whole bill as one part's", () => `{{node:cache1}} alone costs ${cost()}.`],
    ["the whole route as one part's", () => `The database alone takes ${f("path.worst.latency")}.`],
    ["a number by a sum", () => "The bill is the square of the budget."],
    ["a number in slang", () => "The total is a thou."],
    ["a doubling in other words", () => "The bill would be the same again on top."],
  ];
  it.each(FALSE)("refuses %s", (_name, text) => expect(rules(text()), text()).not.toBe(""));

  it("refuses a wrong word for a part, when no option shown makes it true", async () => {
    const alone = await Workspace.open(sampleW1());
    for (const s of ["{{node:db1}} is a NoSQL store.", "Bookings database is a NoSQL store.", "{{node:db1}} is eventually consistent.", "The relational store is gone."])
      expect(checkGate(s, alone.gateCtx(), sampleW1()).ok, s).toBe(false);
    expect(rules("{{node:db1}} is a NoSQL store in option b.")).toBe("");
  });

  const TRUE: [string, () => string][] = [
    ["inside the budget", () => `The total of ${cost()} is inside the budget of ${f("input.budget")}.`],
    ["the headroom as a difference", () => `The bill is lower than the budget by ${f("check.budget.headroom")}.`],
    ["how full a part is", () => `{{node:db1}} is at ${f("node.db1.utilisation.sync")} of its capacity, so little room is left.`],
    ["the slowest path", () => `The slowest path takes ${f("path.worst.latency")} on average.`],
    ["from today's bill", () => `Moving to NoSQL takes the bill from ${f("total.cost", "a")} to ${f("total.cost", "b")}.`],
    ["a verdict", () => "The current design is {{verdict:base}}."],
    ["what would fail", () => "Without the cache, the design could fail its checks."],
    ["a part it lacks", () => "The design has no queue."],
    ["a queue that could be added", () => "A queue in front of the database would smooth the writes."],
    ["the kind it is", () => "{{node:db1}} is a relational store, and it is strongly consistent."],
    ["NoSQL is eventual by default", () => "NoSQL gives up strong consistency by default."],
    ["the busiest parts", () => "{{node:api1}} is the busiest part."],
    ["a loss it does not survive", () => "The design does not survive the loss of the database."],
    ["counting the options", () => "The cheaper of the two is the relational store, and either of the two would do."],
    ["best found", () => "This is the cheapest option found."],
    ["a claim about the option", () => "Both options carry the surge."],
    ["a warning about stale data", () => "Patients may not always read the latest value, because a cache answers some reads."],
  ];
  it.each(TRUE)("lets through %s", (_name, text) => expect(rules(text()), text()).toBe(""));
});

describe("questions answered without a model", () => {
  const ask = async (question: string) => (await advisor({ session: "gate-true-figures", traces: { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] } } as never, sampleW1(), question)).rendered;
  it.each([
    ["Should we buy one bigger database machine or more API servers?", [/A larger instance .*Bookings database/, /More replicas .*Booking API/]],
    ["Should we upgrade the database to sql.large?", [/Bookings database at sql_large/, /13\.33%/]],
    ["Would EC2 be cheaper than containers?", [/^Not compared: how much work a virtual machine takes/]],
    ["Is the API gateway worth it compared with a load balancer?", [/Swap Public load balancer to API Gateway/]],
    ["API gateway versus load balancer?", [/Swap Public load balancer to API Gateway/]],
    ["Double the payload size: what does it cost?", [/with 4 KB a request/, /bill stays the same/]],
    ["Should we replace the cache with NoSQL?", [/^Not compared: .* does a different job/]],
    ["Should we move the database to MongoDB?", [/^The NoSQL store priced here is Amazon DynamoDB/]],
  ] as [string, RegExp[]][])("%s", async (q, wants) => { const text = await ask(q); for (const w of wants) expect(text).toMatch(w); });
});

describe("what the Architect's explanation claims", () => {
  it("is held against the design it speaks of", async () => {
    const w = await Workspace.open(sampleW1());
    await w.run("best", "Best design", sampleW1(), []);
    for (const s of ["The relational store is gone.", "This is the cheapest possible design of all.", "Callers always read the latest value.", "The design now survives the loss of any part."])
      expect(checkGate(s, w.gateCtx(), sampleW1()).ok, s).toBe(false);
  });
});
