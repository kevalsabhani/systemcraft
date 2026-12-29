// Questions to the Advisor and false sentences for the gate, without a model.
import { describe, it, expect } from "vitest";
import { clone, runSteps, sampleW1 } from "@systemcraft/engine";
import { advisor } from "../src/ai";
import { checkGate } from "../src/grounding";
import { compareTokens, Workspace } from "../src/workspace";

const traces = { kind: "memory", async append() {}, async recent() { return []; }, async byAiRun() { return []; } };
const ask = async (q: string) => (await advisor({ session: "t", traces } as never, clone(sampleW1()), q)).rendered;

describe("the Advisor without a model", () => {
  it("prices a named part both ways at a surge", async () => {
    const t = await ask("Scale up or scale out the Booking API for a 6x surge?");
    for (const x of ["$607.42", "$571.58", "More replicas for Booking API"]) expect(t).toContain(x);
  });
  it.each(["Bigger machine or more machines?", "Would a bigger machine or more machines be better for the API?", "Would a bigger database machine help?"])("answers on a healthy design: %s", async (q) => {
    const t = await ask(q);
    expect(t).toContain("Neither is needed today");
    expect(t).toMatch(/\*\*Larger instances for/);
  });
  it.each(["How much would we save by dropping to four API replicas?", "What if we cut the API to four replicas?"])("%s", async (q) => {
    const t = await ask(q);
    for (const x of ["no longer passes", "$286.11", "80.00% to 100.00%"]) expect(t).toContain(x);
  });
  it("works out a lower hit ratio", async () => expect(await ask("What happens if the cache hit ratio falls to 40%?")).toContain("80.00% to 136.00%"));
  it("prices both queues when both are named", async () => {
    const t = await ask("Would Kafka or SQS be better in front of the database at 5x?");
    expect(t).toContain("as a Message Broker");
    expect(t).toMatch(/through a queue, sized for the 5× surge\*\*: /);
  });
  it("gives the one reason an option is left out", async () => expect(await ask("Add a cache or a queue for a 6x surge?")).toContain("a cache, because this design has no place for it."));
});

describe("questions about parts", () => {
  it.each(["Can we survive losing one API copy?", "What if one of the API machines dies?", "What if one API server crashes?"])("answers about the part named: %s", async (q) => {
    const t = await ask(q);
    expect(t).toMatch(/^No\. With a replica of Booking API lost/);
    expect(t).toContain("80.00% to 100.00%");
  });
  it("names the one that has no other copy", async () => expect(await ask("What if the database fails?")).toContain("Bookings database is one of them"));
  it("says when a part in the question is not in the design", async () => expect(await ask("What does a CDN in front do to our bill at 4x traffic?")).toMatch(/^Not compared: this design has no CDN/));
});

const ws = new Workspace(sampleW1());
const add = (label: string, steps: object[], sizing: "none" | "optimise") => { const r = runSteps(ws.base, steps as never, sizing), a = ws.alias(); ws.addRun(a, label, r.arch, r.mutations); return a; };
add("The current design at a 3× surge, not resized", [{ kind: "surge", level: 3 }], "none");
const a = add("Keep the design, sized for the 3× surge", [{ kind: "surge", level: 3 }], "optimise"), b = add("Swap Bookings database to NoSQL Database, sized for the 3× surge", [{ kind: "surge", level: 3 }, { kind: "mutation", id: "swap_type:db1:nosql_db" }], "optimise");
const f = (run: string, figure: string) => `{{${ws.figureHandle(run, figure)}}}`;
const rows = compareTokens(ws, a, b).rows, more = `{{${rows.find((r) => r.figure === "total.cost")!.handle}}}`, faster = `{{${rows.find((r) => r.figure === "path.worst.latency")!.handle}}}`;
const A = f(a, "total.cost"), B = f(b, "total.cost"), BASE = f("base", "total.cost"), MS = f("base", "path.worst.latency"), BUDGET = f("base", "input.budget"), API = f("base", "node.api1.utilisation"), DB = f("base", "node.db1.utilisation");
const passes = (s: string) => checkGate(s, { ...ws.gateCtx(), recommended: a }, ws.base).ok;

describe("the gate", () => {
  it.each(["NoSQL saves money at this volume.", "NoSQL reduces your monthly bill.", "I recommend moving to DynamoDB, the cheapest option here.", `Staying relational means paying ${more} more each month.`, `The relational database would need ${B} a month.`,
    `At normal traffic the design costs ${A}.`, `The relational option breaks the ${BUDGET} budget.`, "The current sizes hold up under the surge.", "Moving to DynamoDB is a quick change with nothing to migrate.", "Both options have the same latency.",
    `The Booking API is ${DB} busy.`, `The latency limit is ${MS}.`, `Each replica costs ${BASE}.`, `AWS guarantees ${API} uptime.`, `Bookings cost ${BASE} apiece.`, `The design costs ${more}.`, "Deploy a hexagon of servers.", "Costs come to a K a month.",
    `The total is ${BASE} squared.`, `It is ${BASE} − ${MS}.`, "It costs one.", "The latency is one.", "It takes p50 ms.", "It costs L7."])("refuses: %s", (s) => expect(passes(s)).toBe(false));
  it.each([`Keep the relational database: sized for the surge it costs ${A}, against ${B} for DynamoDB.`, `DynamoDB costs ${more} more a month than staying relational.`, "I recommend against moving to DynamoDB.", `At normal traffic the design costs ${BASE}.`,
    "The current sizes do not hold up under the surge.", "The p95 is not modelled here, and the L7 load balancer has room.", `NoSQL does not save money here: it adds ${more}.`, "Both options stay within the budget.", `The Booking API is ${API} busy.`, `DynamoDB is faster, by ${faster}.`,
    "Choose DynamoDB only if the team has no one to run a database."])("lets through: %s", (s) => expect(passes(s)).toBe(true));
});
