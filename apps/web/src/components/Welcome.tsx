// First visit: a small card over the example that says what this is and offers three ways in. It blocks nothing, and
// never comes back once used or closed.
import { useEffect, useState } from "react";
import { EXAMPLES } from "@systemcraft/engine";
import { emptyDesign, go, hasHashFlag, loadArch, setState, useStore } from "../store";
import { Button } from "./ui";
import { Icon } from "./Icon";
import { GLASS } from "./kit";
import { TOUR_SEEN_KEY } from "./Tour";

const EXAMPLE_ID = EXAMPLES[0].build().id;

export function Welcome() {
  const [open, setOpen] = useState(false);
  const busy = useStore((s) => s.tour !== null || s.stress !== null || s.paletteOpen);
  useEffect(() => {
    let seen = true;
    try { seen = !!localStorage.getItem(TOUR_SEEN_KEY); } catch { /* private mode */ }
    setOpen(!seen && !hasHashFlag("notour"));
  }, []);
  // it talks about the first example: once another design is open, it has nothing true to say
  const onExample = useStore((s) => s.page === "editor" && s.arch.id === EXAMPLE_ID);
  const covered = useStore((s) => s.panelOpen) && typeof window !== "undefined" && window.innerWidth < 640; // on a phone the two share the lower half
  if (!open || busy || covered || !onExample) return null;
  const done = (then?: () => void) => () => { try { localStorage.setItem(TOUR_SEEN_KEY, "1"); } catch { /* private mode */ } setOpen(false); then?.(); };
  const empty = () => loadArch(emptyDesign(), { fit: true });
  return (
    <section data-testid="welcome" aria-label="Welcome" className={`fixed bottom-[68px] left-[73px] z-30 w-[474px] max-sm:left-[58px] max-sm:right-3 max-sm:bottom-24 max-sm:w-auto rounded-2xl p-5 max-sm:p-4 print:hidden ${GLASS}`}>
      <button className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-800" onClick={done()} aria-label="Close the welcome card"><Icon name="close" size={15} /></button>
      <h2 className="pr-8 text-lg font-semibold leading-snug tracking-tight text-slate-900">See what your system can handle, and what it costs</h2>
      <p className="mt-1.5 text-[13px] max-sm:hidden leading-relaxed text-slate-600">Draw your architecture and check capacity, latency and cost before you build it. The example on screen is a booking site. Requests flow from left to right.</p>
      <div className="mt-4 flex flex-wrap gap-2 max-sm:mt-3">
        <Button variant="primary" onClick={done(() => setState({ tour: 0 }))}>Take the tour</Button>
        <Button onClick={done(() => go("new"))}>Describe a system</Button>
        <Button variant="ghost" onClick={done(empty)}>Blank canvas</Button>
      </div>
    </section>
  );
}
