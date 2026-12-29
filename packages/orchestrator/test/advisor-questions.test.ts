// The gate holds claims against the options themselves, and the Advisor reads what a question asks.
import { describe, expect, it } from "vitest";
import { runSteps, sampleW1 } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import { advisor } from "../src/ai";
import { checkGate } from "../src/grounding";
import type { TraceStore } from "../src/traces";
import { cheapestWords, Workspace } from "../src/workspace";
import { askedSurge, needsConsistency, SHAPE_QUESTION } from "../src/question";

const traces: TraceStore = { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] };
const ctx = { session: "advisor-questions", traces };
const ask = (a: Architecture, q: string) => advisor(ctx, a, q);
const design = (nodes: Partial<Architecture["nodes"][number]>[], edges: [string, string][], workload: object, constraints: object): Architecture => ({ ...sampleW1(), id: "t", name: "t", nodes: nodes.map((n) => ({ position: { x: 0, y: 0 }, config: {}, ...n })), edges: edges.map(([from, to]) => ({ from, to, mode: "sync", traffic: "both", ratio: 1 })), workload: { avgPayloadKB: 2, ...workload }, constraints: { budgetMonthlyUSD: null, maxLatencyMs: null, ...constraints } }) as Architecture;
const ticketShop = () => design([
  { id: "edge", type: "load_balancer", label: "Front door", tier: { instanceSize: "lb.small", replicas: 1 } }, { id: "shop", type: "compute", label: "Ticket shop", tier: { instanceSize: "compute.small", replicas: 3 } },
  { id: "seats", type: "relational_db", label: "Seat inventory", tier: { instanceSize: "sql.medium", replicas: 1 }, config: { storageGb: 50 } }], [["edge", "shop"], ["shop", "seats"]], { rps: 900, readRatio: 0.7 }, { budgetMonthlyUSD: 700, maxLatencyMs: 150 });

describe("the gate holds a claim against the options themselves", () => {
  // the design as it stands is overloaded; "same" resizes it, "cache" adds a cache for less
  const ws = new Workspace(ticketShop());
  const put = (alias: string, label: string, steps: Parameters<typeof runSteps>[1]) => { const r = runSteps(ws.base, steps, "optimise"); if (r.error) throw new Error(r.error); ws.addRun(alias, label, r.arch, r.mutations); };
  const insert = ws.changes().find((m) => m.kind === "insert_cache")!;
  put("same", "The same parts, at the cheapest sizes", []);
  put("cache", "Add an in-memory cache", [{ kind: "mutation", id: `insert_cache:${(insert as { before: string }).before}` }]);
  const same = `{{${ws.figureHandle("same", "total.cost")}}}`, cache = `{{${ws.figureHandle("cache", "total.cost")}}}`, full = `{{${ws.figureHandle("same", "node.edge.utilisation")}}}`;
  const ok = (s: string) => checkGate(s, ws.gateCtx()).ok;
  it.each([
    "Add another pair of replicas.", "Use t w o replicas.", `It is ${same} times higher.`, `Each booking costs ${same}.`, `The Front door runs ${full} below its limit.`,
    `Resizing alone costs ${cache} in total.`, `At ${cache} the cache costs more than resizing at ${same}.`, "The cheapest route is resizing the same parts.",
    "The cache never returns old data.", "NoSQL lowers vendor lock-in.", "No option passes every check.", "Only the cache passes every check.", "The current design is over budget.", "The Ticket shop is not overloaded.",
  ])("refuses: %s", (s) => expect(ok(s)).toBe(false));
  it.each([
    "Seats must never be sold twice.", `Resizing alone costs ${same} in total.`, `At ${cache} the cache costs less than resizing at ${same}.`, "The cheapest route is a cache in front of the store.",
    "The cache may return old data for a moment.", "NoSQL raises vendor lock-in.", "The current design is within the budget.", "The Ticket shop is overloaded.", "Once resized, the Ticket shop is not overloaded.",
  ])("lets through: %s", (s) => expect(checkGate(s, ws.gateCtx())).toMatchObject({ ok: true }));
});

describe("the Advisor reads the question", () => {
  it("prices the way to pass", async () => {
    const r = await ask(ticketShop(), "How do I make it pass?");
    expect(r.rendered).toMatch(/cheapest option that passes every check is/);
    expect(r.report?.recommended).toBeTruthy();
  });
  it("one large server or many small ones is a question about sizes", async () => {
    for (const q of ["one large server or many small ones?", "is a single xlarge box better than five small containers for the shop?"]) expect(SHAPE_QUESTION.test(q)).toBe(true);
    const r = await ask(ticketShop(), "Is a single xlarge box better than five small containers for the shop?");
    expect(r.rendered).toMatch(/Larger instances for Ticket shop.*\n.*More replicas for Ticket shop/);
  });
  it("says what a second copy costs when a part has none", async () => {
    const r = await ask(ticketShop(), "What happens if the database goes down?");
    expect(r.rendered).toMatch(/A second replica of Seat inventory.*brings the total to \$387\.67/);
  });
  it("uses the length and the frequency of a peak", async () => {
    expect(askedSurge("What if we get a 5x surge for two hours every Friday?", ticketShop())).toMatchObject({ level: 5, lasts: { minutes: 120, perMonth: 4 } });
    expect(askedSurge("What about a 5x surge?", ticketShop())?.lasts).toBeUndefined();
    expect((await ask(sampleW1(), "What if we get a 5x surge for two hours every Friday?")).rendered).toContain("The length and the number of peaks you give are used in the bill.");
  });
  it("prices the sizes that make up for a lower hit ratio", async () => {
    const r = await ask(sampleW1(), "What if the cache hit ratio falls to 20%?");
    expect(r.report?.labels[r.report.recommended!]).toMatch(/cheapest sizes that pass/);
  });
  it("names every part that gives way together, and what it cannot price", async () => {
    expect((await ask(sampleW1(), "How much more traffic can it take?")).rendered).toMatch(/Booking API and Bookings database are the first components/);
    expect((await ask(sampleW1(), "What if the database gets 30% slower?")).rendered).toMatch(/Not compared.*slower than its rated speed/);
  });
  it("shows the closest designs when a budget is too small", async () => {
    const r = await ask(ticketShop(), "Under $250 a month, what should we change?");
    expect(r.rendered).toMatch(/No design that was tried fits the budget\. Listed beside/);
    expect(r.rendered).toContain("$293.88");
  });
  it("keeps strong consistency without relying on read copies", async () => {
    expect(needsConsistency("Readers must always see the latest article")).toBe(true);
    const r = await ask(ticketShop(), "Seats must never be sold twice. Which design carries a 3x surge?");
    const best = r.runs.find((x) => x.alias === r.report!.recommended)!;
    expect(best.verdict).toBe("FEASIBLE");
    expect(r.rendered).not.toMatch(/read replicas here/);
  });
  it("says so when the pick is the cheapest to plan for, and another one has the lower total", async () => {
    const a = design([
      { id: "edge", type: "load_balancer", label: "Front door", tier: { instanceSize: "lb.small", replicas: 1 } }, { id: "svc", type: "compute", label: "Ticket service", tier: { instanceSize: "compute.small", replicas: 4 } },
      { id: "pg", type: "relational_db", label: "Seat ledger", tier: { instanceSize: "sql.small", replicas: 1 }, config: { storageGb: 200 } }], [["edge", "svc"], ["svc", "pg"]], { rps: 900, readRatio: 0.7, avgPayloadKB: 3, peakMultiplier: 2 }, { budgetMonthlyUSD: 900, maxLatencyMs: 150 });
    const ws = new Workspace(a), run = (alias: string, id: string, replicas: number) => ws.addRun(alias, alias, { ...a, nodes: a.nodes.map((n) => (n.id === id ? { ...n, tier: { ...n.tier, replicas } } : n)), constraints: { ...a.constraints, maxLatencyMs: null }, workload: { ...a.workload, rps: 100 } }, []);
    run("less", "svc", 4); run("more", "svc", 9);
    expect(cheapestWords(ws, ["less", "more"], "less")).toMatch(/^The cheapest option/);
    expect(cheapestWords(ws, ["less", "more"], "more")).toMatch(/lowest price to plan for that passes every check/);
    const r = await ask(a, "Is the queue worth keeping?");
    expect(r.report!.recommended).toBeTruthy();
  });
});
