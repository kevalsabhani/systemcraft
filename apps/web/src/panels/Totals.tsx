// The engine's issues with their fixes; a click opens the part or connection concerned.
import type { ValidationIssue } from "@systemcraft/shared";
import { select, setState } from "../store";
import { Badge } from "../components/ui";

/** Errors first: they are what stops the design being worked out. */
const RANK: Record<string, number> = { error: 0, warning: 1, info: 2 };

export function DiagnosticsTray({ issues }: { issues: ValidationIssue[] }) {
  if (!issues.length) return <div className="border-t border-slate-200 px-3 py-2 text-xs text-slate-600">No diagnostics.</div>;
  const go = (i: ValidationIssue) => {
    if (i.nodeId) select({ kind: "node", id: i.nodeId });
    else if (i.edgeId) select({ kind: "edge", key: i.edgeId.replace("->", "~") });
    else return;
    setState({ tab: "inspect", panelOpen: true });
  };
  return (
    <ul className="max-h-80 space-y-1 overflow-y-auto border-t border-slate-200 px-3 py-2 text-xs">
      {[...issues].sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((i, k) => {
        const target = i.nodeId ?? i.edgeId;
        return (
          <li key={k}>
            <button className={`flex w-full items-start gap-2 rounded px-1 py-0.5 text-left ${target ? "hover:bg-blue-50" : "cursor-default"}`} onClick={() => go(i)}>
              <Badge tone={i.severity === "error" ? "red" : i.severity === "warning" ? "amber" : "slate"}>{i.severity}</Badge>
              <span className="flex-1">
                <span className="text-slate-800">{i.message}</span> <span className="sr-only">{i.code}</span>
                {i.fix && <span className="block text-emerald-700">Fix: {i.fix}</span>}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
