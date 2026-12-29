// The fixed context the grounding demo and fixtures are checked against: design W1 with a few handles.
import type { Architecture, TokenRef } from "@systemcraft/shared";
import { runEngine, sampleW1 } from "@systemcraft/engine";
import { figureToken, type GateContext } from "./grounding";

import { runInfo } from "./workspace";
export function gateExample(): { gate: GateContext; arch: Architecture } {
  const arch = sampleW1();
  const r = runEngine(arch);
  const handles: Record<string, TokenRef> = {
    f1: figureToken("base", r.figures["total.cost"]),
    f2: figureToken("base", r.figures["path.worst.latency"]),
    f3: figureToken("base", r.figures["node.db1.utilisation.sync"]),
    cmp1: { kind: "comparison", figure: "total.cost", value: 75.19, unit: "usd_per_month", text: "+$75.19" },
    m1: { kind: "mutation", text: "Change Bookings database to the sql_medium tier" },
  };
  return { arch, gate: { handles, nodes: new Map(arch.nodes.map((n) => [n.id, n.label ?? n.id])), runs: new Map([["base", r.verdict]]), runInfo: new Map([["base", runInfo("The current design", arch, r)]]) } };
}
