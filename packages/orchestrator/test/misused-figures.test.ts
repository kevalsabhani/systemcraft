// Real figures used wrongly, words the gate does not know, and a database that stops answering.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Architecture } from "@systemcraft/shared";
import { clone, sampleW1 } from "@systemcraft/engine";
import { meaningReplies } from "../../../eval/meaning-replies";
import { advisor } from "../src/ai";
import { gateExample } from "../src/gate-example";
import { checkGate } from "../src/grounding";
import { databaseDown, type Db } from "../src/platform/db";
import { buildServer } from "../src/server";
import type { TraceStore } from "../src/traces";
import { FakeProvider, ORIGIN, signIn, testDb } from "./platform-helpers";

const traces: TraceStore = { kind: "memory", append: async () => {}, recent: async () => [], byAiRun: async () => [] };
const ask = (a: Architecture, q: string) => advisor({ session: "misused-figures", traces }, a, q);
/** load balancer → service → database */
const chain = (rps: number, readRatio: number, peak: number, budget: number, ms: number, svc: [string, number], db: string, gb: number, name: string): Architecture => {
  const a = clone(sampleW1());
  a.nodes = [{ id: "edge", type: "load_balancer", label: "Edge", tier: { instanceSize: "lb.small", replicas: 1 }, config: {} }, { id: "svc", type: "compute", label: "Service", tier: { instanceSize: svc[0], replicas: svc[1] }, config: {} },
    { id: "sql", type: "relational_db", label: name, tier: { instanceSize: db, replicas: 1 }, config: { storageGb: gb } }];
  a.edges = [{ from: "edge", to: "svc", mode: "sync", traffic: "both", ratio: 1 }, { from: "svc", to: "sql", mode: "sync", traffic: "both", ratio: 1 }];
  a.workload = { ...a.workload, rps, readRatio, peakMultiplier: peak }; a.constraints = { budgetMonthlyUSD: budget, maxLatencyMs: ms };
  return a;
};
const shop = () => chain(600, 0.7, 1, 700, 60, ["compute.small", 3], "sql.small", 200, "Orders DB");
const clinic = () => chain(900, 0.5, 2, 1200, 80, ["compute.medium", 2], "sql.medium", 300, "Patient records");

describe("real figures used wrongly", () => {
  it.each(meaningReplies().map((r) => [r.expected, r.text, r.got] as const))("%s: %s", (expected, _text, got) => expect(got).toBe(expected));
});

describe("words the gate does not know", () => {
  const { gate, arch } = gateExample();
  it.each(["It costs a whole fortune.", "The bill is peanuts.", "Latency is a blink of an eye.", "The total is about siebenhundert.", "It is a c-note a month.", "Costs lOO a month."])("refused: %s", (t) => expect(checkGate(t, gate, arch).ok).toBe(false));
  it.each(["The queue lets the caller go on before the work is stored.", "That leaves two systems to run.", "Serialise the payload once."])("allowed: %s", (t) => expect(checkGate(t, gate, arch).ok).toBe(true));
});

describe("the Advisor", () => {
  it("answers a limit typed in the question against that limit", async () => {
    const r = await ask(shop(), "Is there a cheaper way to reach a 40 ms latency?");
    expect(r.grounding.ok).toBe(true);
    expect(r.rendered).toMatch(/40(?:\.00)? ms/);
  });
  it("prices a managed queue and a broker, cheapest passing first", async () => {
    const r = await ask(clinic(), "Should we put a queue in front of the Patient records database?");
    expect(r.rendered).toMatch(/Message Broker/);
    expect(r.rendered).toContain("$505.38");
  });
  it("offers the cheapest mix of bigger and more", async () => expect((await ask(shop(), "larger instance or more machines for the orders DB?")).grounding.ok).toBe(true));
  it("names every part that gives way together", async () => expect((await ask(sampleW1(), "What breaks first if traffic triples?")).rendered).toMatch(/Booking API and Bookings database give way together/));
  it("says what a part's cost is made of", async () => expect((await ask(shop(), "Why does the Orders DB cost so much?")).rendered).toMatch(/Orders DB/));
  it.each(["Does it survive losing a server?", "Is a single load balancer a risk?"])("answers without failing: %s", async (q) => {
    const a = clone(sampleW1()); for (const n of a.nodes) n.tier.replicas = Math.max(3, n.tier.replicas);
    expect((await ask(a, q)).grounding.ok).toBe(true);
  });
  it("recommends a strictly consistent design when the question needs one", async () => {
    const r = await ask(sampleW1(), "Bookings must never be double-sold. Is the current design right?");
    expect(r.rendered).toContain("$359.38");
  });
});

describe("when the database stops answering", () => {
  const provider = new FakeProvider();
  let db: Db, app: FastifyInstance, client: Awaited<ReturnType<typeof signIn>>, down = false;
  const gone = () => Promise.reject(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
  beforeAll(async () => {
    await provider.start();
    const real = await testDb();
    db = { query: (s, p) => (down ? gone() : real.query(s, p)), tx: (fn) => (down ? gone() : real.tx(fn)), close: () => real.close() };
    app = await buildServer({ logger: false, db, auth: { issuer: provider.issuer, clientId: "client", clientSecret: "secret", publicUrl: ORIGIN, allowedDomains: [], trustEmail: false } });
    client = await signIn(app, provider, { sub: "r10", email: "r10@example.com", name: "R" });
    down = true;
  }, 60_000);
  afterAll(async () => { down = false; await app.close(); await db.close(); await provider.stop(); });
  it.each([["GET", "/api/meter"], ["GET", "/api/projects"], ["POST", "/api/ai/advisor"], ["POST", "/api/ai/draft"]] as const)("%s %s answers 503 and says what still works", async (method, path) => {
    const r = await client.call(method, path, method === "POST" ? { architecture: sampleW1(), question: "Is this OK?", requirement: "300 rps" } : undefined);
    expect(r.status).toBe(503);
    expect(r.body.error).toMatch(/database does not answer.*canvas still works/);
  });
  it("tells a lost connection from a refused statement", () => {
    expect([{ code: "57P01" }, { code: "08006" }, new Error("Connection terminated unexpectedly"), { errors: [{ code: "ECONNREFUSED" }] }].map(databaseDown)).toEqual([true, true, true, true]);
    expect([{ code: "23505" }, new Error("no"), null, "x"].map(databaseDown)).toEqual([false, false, false, false]);
  });
});
