// Lasting growth in a question.
import { expect, it } from "vitest";
import type { Architecture } from "@systemcraft/shared";
import { runArchitect, sampleW1 } from "@systemcraft/engine";
import { advisorTools } from "../src/advisor";
import { Workspace } from "../src/workspace";

const kinds = (tools: ReturnType<typeof advisorTools>): string[] => (tools[0].input_schema as { properties: { steps: { items: { properties: { kind: { enum: string[] } } } } } }).properties.steps.items.properties.kind.enum;
const run = { step: async () => {} } as never;

it("the model can add lasting growth, at the rate the question gives, and only when it asks about it", async () => {
  const ws = await Workspace.open(sampleW1());
  expect(kinds(advisorTools(ws, run, { calls: 0 }, "What happens at a 3x surge?"))).not.toContain("growth");
  const tools = advisorTools(ws, run, { calls: 0 }, "Our normal traffic doubles for good. What should we change?");
  expect(kinds(tools)).toContain("growth");
  const step = { kind: "growth", level: null, mutation: null, node: null, direction: null, mode: null, on: null };
  const { alias } = await tools[0].run({ base: "base", steps: [step], sizing: "optimise" }) as { alias: string };
  const grown = ws.runs.get(alias)!.arch;
  expect([grown.workload.rps, grown.workload.peakMultiplier]).toEqual([2000, sampleW1().workload.peakMultiplier]);
});
