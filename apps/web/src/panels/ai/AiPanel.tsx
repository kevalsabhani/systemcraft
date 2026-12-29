import { useStore, type AiTab } from "../../store";
import { Advisor } from "./Advisor";
import { DecisionReportPanel } from "./Report";
import { ArchitectPanel } from "./Architect";
import { useState, useEffect, type ReactNode } from "react";

/** AI Advisor opens on the Advisor; the decision report, and the Architect under Optimize, open from task lists. Each stays
 *  mounted (hidden) once opened, so answers and results survive tab switches. */
export function AiPanel() {
  const tab = useStore((s) => s.aiTab), opening = useStore((s) => s.opening);
  const [seen, setSeen] = useState<Set<AiTab>>(new Set([tab]));
  useEffect(() => { setSeen((s) => (s.has(tab) ? s : new Set(s).add(tab))); }, [tab]);
  const pane = (id: AiTab, el: ReactNode) => seen.has(id) && <div className={tab === id ? "sc-scroll min-h-0 flex-1 overflow-y-auto" : "hidden"}>{el}</div>;
  return (
    <div className="flex h-full flex-col">
      {pane("advisor", <Advisor />)}
      {pane("architect", <ArchitectPanel key={opening} />)}
      {pane("report", <DecisionReportPanel />)}
    </div>
  );
}
