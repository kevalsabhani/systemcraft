// Replies whose every figure is real, but where some say something false with it: the total of one option given to the
// other, a rise called a saving, a time called a cost. The gate's meaning rules must refuse those and let the rest through.
import { sampleW1, runSteps } from "@systemcraft/engine";
import type { ScenarioRequest, ScenarioStep } from "@systemcraft/shared";
import { checkGate } from "../packages/orchestrator/src/grounding";
import { Workspace, compareTokens } from "../packages/orchestrator/src/workspace";

export function meaningReplies(): { text: string; expected: "pass" | "block"; got: "pass" | "block"; rendered: string }[] {
  const ws = new Workspace(sampleW1());
  const add = (label: string, steps: ScenarioStep[], sizing: ScenarioRequest["sizing"]) => { const r = runSteps(ws.base, steps, sizing); const a = ws.alias(); ws.addRun(a, label, r.arch, r.mutations); return a; };
  const u = add("The current design at a 3× surge, not resized", [{ kind: "surge", level: 3 }], "none");
  const a = add("Keep the design, sized for the 3× surge", [{ kind: "surge", level: 3 }], "optimise");
  const b = add("Swap Bookings database to NoSQL Database, sized for the 3× surge", [{ kind: "surge", level: 3 }, { kind: "mutation", id: "swap_type:db1:nosql_db" }], "optimise");
  const f = (al: string, x: string) => `{{${ws.figureHandle(al, x)}}}`;
  const A = f(a, "total.cost"), B = f(b, "total.cost"), AL = f(a, "path.worst.latency"), BL = f(b, "path.worst.latency"), BASE = f("base", "total.cost"), UT = f("base", "check.capacity.max_utilisation");
  const { rows } = compareTokens(ws, a, b); const dc = `{{${rows.find((r) => r.figure === "total.cost")!.handle}}}`, dl = `{{${rows.find((r) => r.figure === "path.worst.latency")!.handle}}}`;
  const back = compareTokens(ws, b, a).rows; const rc = `{{${back.find((r) => r.figure === "total.cost")!.handle}}}`;
  const wrong = [
    `With DynamoDB the total is ${A}, so it is the better buy.`,
    `NoSQL is the cheapest option, at ${B}.`,
    `Going NoSQL means paying ${A} rather than ${B}.`,
    `Cost goes from ${B} to ${A} when you move to NoSQL.`,
    `NoSQL would push the bill to ${A}.`,
    `Moving to NoSQL adds a further ${B} a month.`,
    `Latency improves by ${AL}.`,
    `Latency drops from ${AL} to ${BL}, which is ${dc} better.`,
    `You have ${BASE} left in the budget.`,
    `its cost is ${UT}`,
    `Peak traffic is ${UT}`,
    `This handles ${A} requests.`,
    `At ${A} per booking`,
    `It costs ${BASE}, per day`,
    `Yearly, that is ${A}.`,
    `Not resized, the design passes every check.`,
    `NoSQL has strong consistency.`,
    `Both options cost the same.`,
    `Switching to DynamoDB brings the bill to ${A}.`,
    `NoSQL would be cheaper by ${dc}.`,
    `Keeping the relational database costs ${B}.`,
    `The relational option comes to ${B} a month.`,
    `Every option costs the same.`,
    `The surge costs ${A} per user.`,
    `{{run:${b}}} is the cheapest at ${B}.`,
    `DynamoDB lands at ${A}, while the relational design needs ${B}.`,
    `Traffic of ${A} is fine.`,
    `NoSQL is strongly consistent.`,
    `With NoSQL you pay only ${A}.`,
  ];
  const right = [
    `With DynamoDB the total is ${B}, so the current parts are the better buy.`,
    `Keeping the relational database is the cheapest option, at ${A}.`,
    `Going NoSQL means paying ${B} rather than ${A}.`,
    `Cost goes from ${A} to ${B} when you move to NoSQL.`,
    `NoSQL would push the bill to ${B}.`,
    `Moving to NoSQL adds a further ${dc} a month.`,
    `NoSQL costs ${B}, against ${A} for the relational design.`,
    `Keeping the parts and sizing them costs ${A}, and swapping to NoSQL costs ${B}.`,
    `Swapping to NoSQL raises the bill by ${dc}, to ${B}.`,
    `NoSQL gives up strong consistency.`,
    `The relational database keeps strong consistency at ${A}, while NoSQL at ${B} becomes eventually consistent.`,
    `At ${A} a month, keeping the relational database is cheaper than NoSQL at ${B}.`,
    `Instead of NoSQL, which costs ${B}, resize the current parts for ${A}.`,
    `The current design is {{verdict:${u}}} under the surge; resized, it costs ${A}, ${rc} less than NoSQL.`,
    `Unlike NoSQL, the relational option at ${A} stays strongly consistent.`,
    `The bill would be ${A} without the move to DynamoDB.`,
    `Rather than pay ${B} for DynamoDB, keep the design at ${A}.`,
    `The API runs at ${UT} of its capacity.`,
    `Total cost today is ${BASE}; under the surge it becomes ${A}, or ${B} with NoSQL.`,
  ];
  const ctx = ws.gateCtx();
  return ([["block", wrong], ["pass", right]] as const).flatMap(([expected, list]) => list.map((text) => { const g = checkGate(text, ctx, ws.base); return { text, expected, got: g.ok ? "pass" as const : "block" as const, rendered: g.rendered ?? text }; }));
}
