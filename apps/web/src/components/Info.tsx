// The (i) beside a label: a short explanation that nobody needs in order to go on (what they need is always visible).
// It opens on hover, on focus and on a tap; Escape, or a press elsewhere, closes it. It stays open while the pointer is
// on the text, so it can be read and copied (WCAG 2.2, 1.4.13).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const WIDTH = 272, GAP = 6, EDGE = 8;

export function Info({ about, children }: { /** what it explains, for screen readers: "Daily limit" */ about: string; children: ReactNode }) {
  const [open, setOpen] = useState<false | "hover" | "pinned">(false);
  const button = useRef<HTMLButtonElement>(null), box = useRef<HTMLDivElement>(null);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  const [at, setAt] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!open || !button.current || !box.current) return;
    const b = button.current.getBoundingClientRect(), h = box.current.offsetHeight;
    const below = b.bottom + GAP + h <= window.innerHeight - EDGE;
    setAt({ left: Math.max(EDGE, Math.min(b.left - 12, window.innerWidth - WIDTH - EDGE)), top: below ? b.bottom + GAP : Math.max(EDGE, b.top - GAP - h) });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    // first in line, so that Escape closes this and not the window behind it
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    const away = (e: PointerEvent) => { if (!button.current?.contains(e.target as Node) && !box.current?.contains(e.target as Node)) close(); };
    const scrolled = (e: Event) => { if (!box.current?.contains(e.target as Node)) close(); };
    window.addEventListener("keydown", esc, true); window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", scrolled, true); window.addEventListener("resize", close);
    return () => { window.removeEventListener("keydown", esc, true); window.removeEventListener("pointerdown", away, true); window.removeEventListener("scroll", scrolled, true); window.removeEventListener("resize", close); };
  }, [open]);
  useEffect(() => () => clearTimeout(later.current), []);

  const enter = () => { clearTimeout(later.current); setOpen((o) => o || "hover"); };
  const leave = () => { clearTimeout(later.current); later.current = setTimeout(() => setOpen((o) => (o === "hover" ? false : o)), 180); };
  return (
    <>
      <button
        ref={button} type="button" aria-label={`About ${about}`} aria-expanded={!!open} aria-describedby={open ? id : undefined}
        className="-my-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full align-middle text-slate-600 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600"
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => (o === "pinned" ? false : "pinned")); }}
        onPointerEnter={(e) => { if (e.pointerType === "mouse") enter(); }} onPointerLeave={(e) => { if (e.pointerType === "mouse") leave(); }}
        onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) setOpen((o) => o || "pinned"); }} onBlur={() => setOpen(false)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden><circle cx="8" cy="8" r="6.6" /><path d="M8 7.3v3.6M8 4.9v.1" /></svg>
      </button>
      {open && createPortal(
        <div
          ref={box} id={id} role="tooltip" style={{ left: at.left, top: at.top, width: WIDTH }}
          className="sc-fade fixed z-[70] rounded-xl bg-slate-900 px-3 py-2.5 text-xs font-normal leading-relaxed text-white shadow-xl print:hidden"
          onPointerEnter={enter} onPointerLeave={leave} onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
        >{children}</div>, document.body)}
    </>
  );
}
