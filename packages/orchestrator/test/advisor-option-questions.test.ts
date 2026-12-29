import { describe, expect, it } from "vitest";
import { runSteps, sampleW1 } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import { advisor, decisionReport } from "../src/ai";
import { checkExplanationChanges } from "../src/architect-ai";
import { checkGate } from "../src/grounding";
import { askedLimits, swapPair } from "../src/question";
import { Workspace } from "../src/workspace";

const traces = { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] };
const ctx = { session: "advisor-options", traces } as never;
const n = (id: string, type: string, label: string, tier = "", replicas = 1, config = {}) => ({ id, type, label, tier: { instanceSize: tier, replicas }, config });
const e = (from: string, to: string, traffic = "both") => ({ from, to, mode: "sync", traffic, ratio: 1 });
const design = (nodes: unknown, edges: unknown, workload = {}, constraints = {}) => ({ ...sampleW1(), nodes, edges, workload: { ...sampleW1().workload, ...workload }, constraints: { ...sampleW1().constraints, ...constraints } }) as unknown as Architecture;
const chat = () => design([n("gw", "api_gateway", "Chat edge", "apigw.tier1"), n("svc", "compute", "Message service", "compute.small", 2), n("db", "nosql_db", "Message store", "nosql.read")], [e("gw", "svc"), e("svc", "db")], { rps: 900 }, { budgetMonthlyUSD: 900 });
const shop = () => design([n("edge", "load_balancer", "Front door", "lb.small"), n("api", "compute", "Ticket API", "compute.small", 3), n("db", "relational_db", "Seat ledger", "sql.small", 1, { storageGb: 50 })], [e("edge", "api"), e("api", "db")], { rps: 900, readRatio: 0.7 }, { budgetMonthlyUSD: 600, maxLatencyMs: null });

describe("questions about options", () => {
  it("reads which two parts a comparison is between, by kind or by a part's own name", () => {
    const nodes = chat().nodes;
    expect(swapPair("is postgres cheaper than dynamodb for this?", nodes)).toMatchObject({ from: "nosql_db", to: "relational_db" });
    expect(swapPair("would a relational database be cheaper than the message store?", nodes)).toMatchObject({ from: "nosql_db", to: "relational_db" });
  });
  it("prices the comparison, and says what comes closest when nothing passes", async () => {
    const r = await advisor(ctx, chat(), "Is Postgres cheaper than DynamoDB for this?");
    expect(r.rendered).toMatch(/Swap Message store to Relational Database/);
    expect(r.rendered).toMatch(/comes closest|cheapest option that passes/);
  });
  it("says that it has no price for a serverless database, instead of pricing a function", async () => {
    const r = await advisor(ctx, chat(), "Should we use Aurora Serverless?");
    expect(r.rendered).toMatch(/no price or model for it here: a database that scales by itself/);
    expect(r.rendered).not.toMatch(/Serverless Function/);
  });
  it("answers an open question about risk without a yes or a no, and what doing nothing means", async () => {
    expect((await advisor(ctx, shop(), "What is the risk of losing the Seat ledger?")).rendered).toMatch(/^Seat ledger has no second replica/);
    expect((await advisor(ctx, shop(), "What if we do nothing?")).rendered).toMatch(/^The current design is/);
  });
  it("takes both limits of a question, and says which option is the faster one", async () => {
    expect(askedLimits("Can we do it for $700 a month and 120 ms?")).toMatchObject({ budget: 700, maxLatencyMs: 120, unused: false });
    expect((await advisor(ctx, sampleW1(), "Which is faster here, NoSQL or SQL?")).rendered).toMatch(/Swap Bookings database to NoSQL Database\*\* is the quicker one here/);
  });
  it("a report with a design that has errors shows no raw token", async () => {
    const bad = design([n("a", "compute", "A", "compute.small"), n("b", "nope", "B")], [e("a", "b")]);
    const r = await decisionReport(ctx, bad, [{ label: "One", steps: [], sizing: "none" }, { label: "Two", steps: [], sizing: "none" }]);
    expect(r.rendered).not.toMatch(/\{\{|null/);
  });
});

describe("the gate, on changes in other words", () => {
  const ws = new Workspace(shop());
  const put = (alias: string, label: string, steps: { kind: "mutation"; id: string }[]) => { const r = runSteps(ws.base, steps, "optimise"); ws.addRun(alias, label, r.arch, r.mutations); };
  put("same", "The same parts, at the cheapest sizes", []);
  put("cache", "Add an in-memory cache", [{ kind: "mutation", id: "insert_cache:db" }]);
  put("nosql", "Swap Seat ledger to NoSQL Database", [{ kind: "mutation", id: "swap_type:db:nosql_db" }]);
  const total = (alias: string) => `{{${ws.figureHandle(alias, "total.cost")}}}`;
  it.each([
    `Today the design costs ${total("same")}.`, `${total("nosql")} is within the budget.`, "Moving to NoSQL keeps within the budget.", `The bill falls to ${total("nosql")} with NoSQL.`, "NoSQL is {{verdict:same}}.",
    "NoSQL wins on price.", "The cheaper of these is NoSQL.", "After the swap to NoSQL the bill stays the same.", "Response time rises with NoSQL.", "Ticket API is the least busy part.", "Relational databases give up strong consistency.",
    "The cache makes every read current.", "NoSQL guarantees that a seat is never sold twice.", "The swap to NoSQL takes no work.", "Adding a cache has no downside.", "Nearly all reads hit the cache.", "Use as many copies as there are weekdays.", "A trinity of copies is enough.", "It has unlimited capacity.",
  ])("refuses: %s", (s) => expect(checkGate(s, ws.gateCtx()).ok).toBe(false));
  it.each([
    `Today the design costs ${total("base")}.`, `${total("cache")} is within the budget.`, "Seat ledger is the bottleneck.", "NoSQL gives up strong consistency.", `The bill falls to ${total("cache")} with the cache.`, "The cheapest option is the cache.", "Response time falls with NoSQL.", "The cache may return old data for a moment.",
  ])("allows: %s", (s) => expect(checkGate(s, ws.gateCtx())).toMatchObject({ ok: true }));
  it("sees a change that is claimed with an -ing verb", () => expect(checkExplanationChanges("It works by dropping the cache.", new Set(), []).ok).toBe(false));
});
