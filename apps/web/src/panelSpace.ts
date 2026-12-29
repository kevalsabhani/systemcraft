// How much of the canvas the side panel covers. The panel, the canvas controls, the messages and the stress card all
// place themselves by this one figure, so a wider panel never hides them.
import { useEffect, useState } from "react";
import { useStore, type AppState } from "./store";

const GAP = 12, NARROW = 380, WIDE = 720, PHONE = 640, CAN_WIDEN = 1024;

/** A tool is open inside a tab, not the tab's own front page: only a tool can use a wider panel. */
export const toolOpen = (s: Pick<AppState, "tab" | "whatIf" | "improve" | "aiTab">): boolean =>
  (s.tab === "scenarios" && s.whatIf !== "home") || (s.tab === "advise" && s.improve !== "home") || (s.tab === "ai" && s.aiTab !== "advisor");

/** The pixels the open panel covers on the right. On a phone it covers the lower half instead, so none. */
export function panelSpace(s: Pick<AppState, "panelOpen" | "panelWide" | "tab" | "whatIf" | "improve" | "aiTab">, windowWidth: number): number {
  if (!s.panelOpen || windowWidth < PHONE) return 0;
  return Math.min(s.panelWide && toolOpen(s) && windowWidth >= CAN_WIDEN ? WIDE : NARROW, windowWidth - 2 * GAP) + GAP;
}

/** The window's width, kept up to date. */
export function useWindowWidth(): number {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => { const f = () => setW(window.innerWidth); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  return w;
}

export function usePanelSpace(): number {
  const w = useWindowWidth();
  return useStore((s) => panelSpace(s, w));
}
