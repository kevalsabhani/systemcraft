import { readAccess } from "../src/user-key";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { sampleW1, flashSale } from "@systemcraft/engine";
import { checkGate } from "../src/grounding";
import { GROUNDING_FIXTURES } from "../src/fixtures";
import { gateExample } from "../src/gate-example";

describe("grounding gate (GG2, GG3, GG5, GG8 and number words)", () => {
  const { gate, arch } = gateExample();
  for (const fx of GROUNDING_FIXTURES) {
    it(`fixture ${fx.id} → ${fx.expected}`, () => {
      const r = checkGate(fx.prose, gate, arch);
      expect(r.ok, JSON.stringify(r.violations)).toBe(fx.expected === "pass");
      if (fx.rule) expect(r.violations.map((v) => v.rule)).toContain(fx.rule);
    });
  }
  it("renders tokens to engine values", () => {
    const r = checkGate("{{node:db1}} costs part of {{f1}}; worst path {{f2}}; it is {{verdict:base}}.", gate, arch);
    expect(r.rendered).toBe("Bookings database costs part of $322.15; worst path 127.09 ms; it is FEASIBLE.");
  });
  it("blocks every numeral, currency, percent and multiplication sign, with positions", () => {
    const r = checkGate("Costs $412, is 92% busy, needs ×2 and ٣ more.", gate, arch);
    expect(r.violations.map((v) => v.token)).toEqual(["$412,", "92%", "×2", "٣"]);
  });
  it("LINK: blocks web and mail addresses, Markdown links and HTML, and leaves ordinary prose alone", () => {
    for (const s of ["See https://evil.test/x", "Go to www.evil.test", "Mail help@evil.test now", "[details](evil)", "![x](evil)", "<img src=x>", "Visit evil.com today"])
      expect(checkGate(s, gate, arch).violations.some((v) => v.rule === "LINK"), s).toBe(true);
    for (const s of ["Reads go to the cache first, and/or the database.", "The queue (async) absorbs the spike: writes wait."])
      expect(checkGate(s, gate, arch).violations, s).toEqual([]);
  });
  it("GG8: at most 4,000 characters", () => {
    expect(checkGate("word ".repeat(900), gate, arch).violations.some((v) => v.rule === "GG8")).toBe(true);
  });
  it("refuses every counting word, and allows only counts of the answer's own options", () => {
    for (const t of ["one cache and two databases", "The cache absorbs nine in ten reads.", "Only one in five calls reaches the store.", "ten to one", "seven caches and nine gateways", "four-way replication", "five services share the work",
      "Keep one replica.", "It needs eight gigs of memory.", "It uses four gigabits.", "Two options out of five pass.", "Use dual-node brokers.", "It is a zero-cost change."]) expect(checkGate(t, gate, arch).ok, t).toBe(false);
    for (const t of ["There are two options.", "The two differ in cost.", "Either of the two.", "One queue takes the writes.", "one of the parts", "It survives losing one replica.", "A two-phase commit.", "Requests go one by one."]) expect(checkGate(t, gate, arch).violations, t).toEqual([]);
  });
});

// ---- the LLM path, with the model replaced by recorded replies that call the real tools ----
type Call = { messages: { role: string; content: unknown }[]; tools?: { name: string; run: (i: Record<string, unknown>) => Promise<unknown> }[] };
const replies: ((call: Call) => Promise<unknown>)[] = [];
vi.mock("../src/llm", () => ({
  callStructured: vi.fn(async (call: Call) => {
    const f = replies.shift();
    const value = f ? await f(call) : { markdown: "It is {{verdict:base}}.", options: null, recommended: null };
    return { value, rawText: JSON.stringify(value), messages: [...call.messages, { role: "assistant", content: JSON.stringify(value) }], usage: { inputTokens: 1000, outputTokens: 200 }, toolCalls: [], stopReason: "end_turn" };
  }),
  describeLlmError: (e: Error) => e.message,
  LlmRefusal: class extends Error {},
}));
const access = readAccess({ "x-ai-key": "sk-ant-api03-recorded-model" });

const handleIn = (text: string, figure: string) => text.split("\n").find((l) => l.split(" | ")[1] === figure)?.split(" | ")[0];
const tool = (c: Call, name: string) => c.tools!.find((t) => t.name === name)!;
const firstUser = (c: Call) => String(c.messages[0].content);

describe("Advisor with a recorded model", async () => {
  const { advisor, architect, draft } = await import("../src/ai");
  const rows: { payload?: unknown }[] = [];
  const traces = { kind: "memory" as const, async append(r: { payload?: unknown }) { rows.push(r); }, async recent() { return []; }, async byAiRun(id: string) { return rows.filter((r) => (r.payload as { aiRunId?: string })?.aiRunId === id) as never; } };
  beforeEach(() => { replies.length = 0; });

  it("a draft shows the model's reason only when it passes the gate", async () => {
    const topology = { nodes: [{ key: "api", type: "compute" }, { key: "db", type: "relational_db" }], edges: [{ from: "api", to: "db", mode: "sync", traffic: "both" }] };
    const reason = async (rationale: string) => { replies.push(async () => ({ topology, stated: [], rationale })); const d = await draft({ session: "draft-gate-1", traces, access } as never, "A shop with 200 rps"); expect(d.label).toBe("llm"); return d.rationale; };
    expect(await reason("The API keeps the records in a relational store.")).toContain("The API keeps the records in a relational store.");
    for (const own of ["For the API, a fleet of two is enough.", "It costs $90 a month."]) expect(await reason(own), own).not.toContain(own);
  });

  it("NoSQL for a 3× surge: two scenarios, compare, grounded answer, code-built report", async () => {
    replies.push(async (c) => {
      const mutHandle = firstUser(c).split("\n").find((l) => l.endsWith("to NoSQL Database"))!.split(" | ")[0];
      const step = (extra: object) => ({ kind: "surge", level: "surge_3x", mutation: null, node: null, direction: null, mode: null, on: null, ...extra });
      const a = (await tool(c, "run_scenario").run({ base: "base", steps: [step({})], sizing: "repair", label: "Keep relational" })) as { alias: string; summary: string };
      const b = (await tool(c, "run_scenario").run({ base: "base", steps: [step({}), step({ kind: "mutation", level: null, mutation: mutHandle })], sizing: "repair", label: "Swap to NoSQL" })) as { alias: string; summary: string };
      const cmp = (await tool(c, "compare").run({ a: a.alias, b: b.alias })) as { rows: string[] };
      const dCost = cmp.rows.find((r) => r.split(" | ")[1] === "total.cost")!.split(" | ")[0];
      return { markdown: `Keeping {{node:db1}} relational costs {{${handleIn(a.summary, "total.cost")}}} a month in total. Moving it to NoSQL costs {{${handleIn(b.summary, "total.cost")}}}, a difference of {{${dCost}}}. Both are {{verdict:${a.alias}}}.`, options: [a.alias, b.alias], recommended: a.alias };
    });
    const r = await advisor({ session: "test-session-1", traces, access }, sampleW1(), "Should we move the database to NoSQL for a 3× surge?");
    expect(r.label).toBe("llm");
    expect(r.grounding.ok).toBe(true);
    expect(r.rendered).toBe("Keeping Bookings database relational costs $400.01 a month in total. Moving it to NoSQL costs $694.21, a difference of +$294.20. Both are FEASIBLE.");
    expect(r.report?.recommended).toBe(r.runs[1].alias);
    expect(r.report?.rows.find((x) => x.figure === "node.db1.cost")?.values).toBeTruthy();
  });

  it("blocks an invented number, retries once, then accepts", async () => {
    replies.push(async () => ({ markdown: "It costs about $412 a month.", options: null, recommended: null }));
    replies.push(async (c) => ({ markdown: `It costs {{${handleIn(firstUser(c), "total.cost")}}}.`, options: null, recommended: null }));
    const r = await advisor({ session: "test-session-2", traces, access }, sampleW1(), "cost?");
    expect(r.grounding).toMatchObject({ ok: true, attempts: 2 });
    expect(r.rendered).toBe("It costs $322.15.");
  });

  it("GG7: refuses a recommendation of an option that fails when another passes", async () => {
    replies.push(async (c) => {
      const s = (extra: object) => ({ kind: "surge", level: "surge_3x", mutation: null, node: null, direction: null, mode: null, on: null, ...extra });
      const a = (await tool(c, "run_scenario").run({ base: "base", steps: [s({})], sizing: "none", label: "Unscaled" })) as { alias: string };
      const b = (await tool(c, "run_scenario").run({ base: "base", steps: [s({})], sizing: "repair", label: "Scaled" })) as { alias: string };
      return { markdown: "Go with the first option.", options: [a.alias, b.alias], recommended: a.alias };
    });
    replies.push(async () => ({ markdown: "twice the cost", options: null, recommended: null }));
    const r = await advisor({ session: "test-session-3", traces, access }, sampleW1(), "which one?");
    expect(r.label).toBe("template");
  });

  it("falls back to a template answer after two rejected replies", async () => {
    replies.push(async () => ({ markdown: "twice as expensive", options: null, recommended: null }), async () => ({ markdown: "about 50 ms", options: null, recommended: null }));
    const r = await advisor({ session: "test-session-4", traces, access }, flashSale(), "what now?");
    expect(r.label).toBe("template");
    expect(r.grounding.ok).toBe(false);
    expect(r.rendered).toMatch(/INFEASIBLE/);
  });

  it("Architect: an LLM plan is verified, sized and recorded; illegal handles are refused", async () => {
    replies.push(async (c) => {
      const h = firstUser(c).split("\n").find((l) => l.endsWith("to NoSQL Database"))!.split(" | ")[0];
      const cost = handleIn(firstUser(c), "total.cost")!; // the model knows figures by handle, never by name
      return { plans: [{ mutations: [h], reason: "Writes outgrow every relational tier.", predictions: [{ figure: cost, direction: "up" }, { figure: cost, direction: "same" }] }, { mutations: ["m99"], reason: "Bad.", predictions: [] }] };
    });
    const r = await architect({ session: "test-session-5", traces, access }, flashSale(), {});
    expect(r.result.verdict).toBe("FEASIBLE");
    expect(r.result.bestResult?.monthlyCost.value).toBe(1478.08);
    expect(r.result.ledger.some((l) => l.source === "llm" && l.decision === "KEPT_BEST")).toBe(true);
    expect(r.result.ledger.some((l) => l.source === "llm" && l.decision === "ILLEGAL_STEP")).toBe(true);
    // opposite predictions on one figure: exactly one can be right (the live run scored none, as handles were not resolved)
    const kept = r.result.ledger.find((l) => l.source === "llm" && l.decision === "KEPT_BEST")!;
    const before = r.result.start.figures["total.cost"].value!, after = r.result.bestResult!.monthlyCost.value!;
    expect(kept.predictions).toEqual({ total: 2, confirmed: after > before ? 1 : 0 });
    expect(after).toBeGreaterThan(before);
  });

  // Found live (Architect on the flash sale): the explanation named a rejected candidate ("send the writes through a
  // queue") as the accepted change. Numbers were all grounded; the change was not.
  const architectWith = (explain: (call: Call, rejected: string, accepted: string) => unknown) => {
    let rejected = "";
    const dispatch = async (c: Call) => {
      const u = firstUser(c);
      if (u.startsWith("task: plans")) {
        if (!rejected) {
          rejected = u.split("\n").find((l) => / through a queue$/.test(l))?.split(" | ")[1] ?? "";
          const h = u.split("\n").find((l) => l.endsWith("to NoSQL Database"))!.split(" | ")[0];
          return { plans: [{ mutations: [h], reason: "Writes outgrow every relational tier.", predictions: [] }] };
        }
        return { plans: [] };
      }
      const accepted = /accepted changes: \{\{(m\d+)\}\}/.exec(u)?.[1] ?? "";
      return explain(c, rejected, accepted);
    };
    for (let i = 0; i < 12; i++) replies.push(dispatch);
  };

  it("Architect explanation: naming a rejected candidate as the change made falls back to the code's explanation", async () => {
    architectWith((_c, rejected) => ({ markdown: `The accepted change was ${rejected}, which makes it {{verdict:best}}.` }));
    const r = await architect({ session: "test-session-7", traces, access }, flashSale(), {});
    expect(r.result.bestResult?.monthlyCost.value).toBe(1478.08);
    expect(r.grounding.ok).toBe(false);
    expect(r.grounding.violations.filter((v) => v.rule !== "ARCH_CHANGE")).toEqual([]);
    expect(r.grounding.violations.some((v) => v.rule === "ARCH_CHANGE" && /through a queue/i.test(v.token))).toBe(true);
    // the plans came from the model, so the run stays "llm"; the rejected explanation is replaced by the code's
    expect(r.label).toBe("llm");
    expect(r.rendered.startsWith(r.result.explanation)).toBe(true);
    expect(r.rendered).not.toMatch(/through a queue/);
  });

  it("Architect explanation: citing the accepted change by its handle passes, after a sentence code writes", async () => {
    architectWith((_c, _rejected, accepted) => ({ markdown: `With {{${accepted}}} the design is {{verdict:best}}.` }));
    const r = await architect({ session: "test-session-8", traces, access }, flashSale(), {});
    expect(r.grounding.ok).toBe(true);
    expect(r.label).toBe("llm");
    expect(r.rendered).toMatch(/^Best found\. \d+ designs checked\. Accepted change: Swap .* to NoSQL Database\.( New or changed components, as sized: [^.]*\.)?( Resized by the Sizer: [^.]*\.)? With /);
  });

  it("checkExplanationChanges flags rejected handles and rejected descriptions, case-insensitively", async () => {
    const { checkExplanationChanges } = await import("../src/ai");
    expect(checkExplanationChanges("Used {{m2}}.", new Set(["m2"]), ["send the writes through a queue"]).ok).toBe(true);
    expect(checkExplanationChanges("Used {{m3}}.", new Set(["m2"]), []).violations[0].token).toBe("{{m3}}");
    expect(checkExplanationChanges("We will Send the writes through a queue.", new Set(), ["send the writes through a queue"]).ok).toBe(false);
  });

  // A free-text run label from the model reached the report and the run list without
  // the gate. Labels are now written by code from the steps; plan and constraint reasons are gated.
  it("run labels are written by code: a model's \"$50 more, 99.99% uptime, 3x\" label never reaches the report", async () => {
    replies.push(async (c) => {
      const step = (extra: object) => ({ kind: "surge", level: "surge_3x", mutation: null, node: null, direction: null, mode: null, on: null, ...extra });
      const a = (await tool(c, "run_scenario").run({ base: "base", steps: [step({})], sizing: "none", label: "Unscaled" })) as { alias: string };
      const b = (await tool(c, "run_scenario").run({ base: "base", steps: [step({})], sizing: "repair", label: "Scaled: just $50 more, 99.99% uptime, 3x faster" })) as { alias: string; name: string };
      return { markdown: `Both options were run: {{verdict:${a.alias}}} and {{verdict:${b.alias}}}.`, options: [a.alias, b.alias], recommended: b.alias };
    });
    const r = await advisor({ session: "test-session-9", traces, access }, sampleW1(), "which one?");
    expect(r.label).toBe("llm");
    const shown = JSON.stringify([r.runs.map((x) => x.label), r.report?.labels]);
    for (const bad of ["$50", "99.99", "3x", "faster"]) expect(shown).not.toContain(bad);
    expect(r.runs.map((x) => x.label)).toContain("3× surge, sized to the cheapest that passes");
  });

  // Found in the live check of 2026-12-22: every first Advisor draft was refused, mostly for wording the prompt itself used
  // ("up to a fifth", "nine in ten") or for the surge level the question named.
  it("the surge level the question names is cited as a figure; any other typed number is still refused", async () => {
    const surged = async (c: Call) => {
      const step = { kind: "surge", level: "surge_3x", mutation: null, node: null, direction: null, mode: null, on: null };
      return (await tool(c, "run_scenario").run({ base: "base", steps: [step], sizing: "repair" })) as { alias: string };
    };
    replies.push(async (c) => { const a = await surged(c); return { markdown: `Resizing copes with the 3× surge: {{verdict:${a.alias}}}.`, options: ["base", a.alias], recommended: a.alias }; });
    const ok = await advisor({ session: "test-session-20", traces, access }, sampleW1(), "Will this cope with a 3× surge?");
    expect(ok.grounding.attempts).toBe(1);
    expect(ok.label).toBe("llm");
    expect(ok.rendered).toMatch(/copes with the 3(\.00)?× surge: FEASIBLE/);
    for (const claim of ["It is 3× faster", "It copes with a 4× surge", "It costs $3× surge"]) {
      const bad = async (c: Call) => { const a = await surged(c); return { markdown: `${claim}: {{verdict:${a.alias}}}.`, options: ["base", a.alias], recommended: a.alias }; };
      replies.length = 0; replies.push(bad, bad);
      const r = await advisor({ session: "test-session-21", traces, access }, sampleW1(), "Will this cope with a 3× surge?");
      expect(r.label, claim).toBe("template");
    }
  });

  it("the Advisor prompt uses no quantity its own gate refuses", async () => {
    let system = "";
    replies.push(async (c) => { system = JSON.stringify((c as unknown as { system?: unknown }).system ?? c.messages); return { markdown: "It is {{verdict:base}}.", options: null, recommended: null }; });
    await advisor({ session: "test-session-22", traces, access }, sampleW1(), "Is it safe?");
    expect(system).toMatch(/You are the SystemCraft Advisor/);
    expect(system).not.toMatch(/a fifth|nine runs in ten|nine in ten/);
  });

  it.each([[false], [true]])("a queue the model proposes is shown by its label, and refused ahead of a strongly consistent store: %s", async (strong) => {
    const a = sampleW1(); a.workload.peakMultiplier = 10; a.constraints.maxLatencyMs = 200;
    for (let i = 0; i < 12; i++) replies.push(async (c) => {
      if (!firstUser(c).startsWith("task: plans")) return { markdown: "It is {{verdict:best}}." };
      const hs = firstUser(c).split("\n").filter((l) => / through a queue$/.test(l)).map((l) => l.split(" | ")[0]);
      return { plans: hs.map((h) => ({ mutations: [h], reason: "Takes the writes off the path.", predictions: [] })) };
    });
    const r = await architect({ session: "test-session-23", traces, access }, a, strong ? { constraints: [{ kind: "require_strong_consistency", node: "db1" }] } : {});
    if (strong) expect(r.result.changes.join()).not.toMatch(/queue/);
    else { expect(r.label).toBe("llm"); expect(r.result.changes.join()).toMatch(/through a queue/); }
    for (const n of r.result.notes) expect(r.rendered).toContain(n);
    expect(r.rendered).not.toMatch(/\bq_[0-9a-f]{8}\b/);
  });

  it("plan reasons and constraint reasons that state numbers are refused", async () => {
    const { suggestConstraints } = await import("../src/ai");
    replies.push(async () => ({ constraints: [{ kind: "require_strong_consistency", node: "db1", reason: "Saves $50 a month and keeps 99.99% uptime" }] }));
    const s = await suggestConstraints({ session: "test-session-10", traces, access }, sampleW1(), "bookings must be strongly consistent");
    expect(s.suggestions[0].reason).toBeUndefined();
    expect(s.suggestions[0].reasonRendered).toBeUndefined();
    for (let i = 0; i < 12; i++) replies.push(async (c) => {
      const u = firstUser(c);
      if (!u.startsWith("task: plans")) return { markdown: "It is {{verdict:best}}." };
      const h = u.split("\n").find((l) => l.endsWith("to NoSQL Database"))?.split(" | ")[0];
      return { plans: [{ mutations: h ? [h] : [], reason: "Saves $50 and gives 99.99% uptime, 3x faster", predictions: [] }] };
    });
    const r = await architect({ session: "test-session-11", traces, access }, flashSale(), {});
    expect(JSON.stringify(r.result.ledger.map((l) => l.reason))).not.toMatch(/\$50|99\.99|3x/);
  });

  // With the provider down the Architect still said "llm" though every candidate was deterministic.
  it("Architect with the provider down is labelled baseline", async () => {
    for (let i = 0; i < 20; i++) replies.push(async () => { throw new Error("provider unreachable"); });
    const r = await architect({ session: "test-session-12", traces, access }, flashSale(), {});
    expect(r.result.ledger.some((l) => l.source === "llm")).toBe(false);
    expect(r.label).toBe("baseline");
    expect(r.result.bestResult?.monthlyCost.value).toBe(1478.08);
    replies.length = 0;
  });

  it("Draft: numbers come from the requirement's words; a bad quote is dropped, and code reads the words the model missed", async () => {
    replies.push(async () => ({
      topology: { nodes: [{ key: "lb", type: "load_balancer" }, { key: "api", type: "compute" }, { key: "db", type: "nosql_db" }], edges: [{ from: "lb", to: "api", mode: "sync", traffic: "both" }, { from: "api", to: "db", mode: "sync", traffic: "both" }] },
      stated: [{ field: "rps", quote: "2,000 RPS normally" }, { field: "budget", quote: "$9,000/month" }, { field: "peakMultiplier", quote: "10× peaks" }],
      rationale: "A stateless API in front of an elastic store.",
    }));
    const r = await draft({ session: "test-session-6", traces, access }, "Flash-sale checkout: 2,000 RPS normally, 10× peaks, $3,000/month.");
    expect(r.label).toBe("llm");
    expect(r.form.filter((f) => !f.assumed).map((f) => [f.field, f.value])).toEqual([["rps", 2000], ["peakMultiplier", 10], ["budget", 3000]]);
    expect(r.diagnostics.map((d) => d.code)).toContain("STATED_VALUE_REJECTED");
    expect(r.architecture.workload.peakMultiplier).toBe(10);
  });
});
