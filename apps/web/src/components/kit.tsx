// Small presentational pieces for the "summary first, details on demand" layout.
import { useEffect, useState, type ReactNode } from "react";

/** Floating surface used for the top bar, the side panel and popovers. */
export const GLASS = "border border-slate-200 bg-white shadow-[0_4px_16px_-6px_rgba(15,23,42,0.14)]";
/** A bordered pane inside a panel. */
export const PANE = "border border-slate-200 bg-white";

/** A soft card inside a panel. */
export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-xl p-3.5 ${PANE} ${className}`}>{children}</div>;
}

/** A labelled headline figure. */
export function Stat({ label, children, sub, className = "" }: { label: ReactNode; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="text-[11px] font-medium text-slate-600">{label}</div>
      <div className="mt-0.5 truncate text-lg font-semibold tracking-tight text-slate-900 tabular-nums">{children}</div>
      {sub && <div className="mt-0.5 text-[11px] text-slate-600">{sub}</div>}
    </div>
  );
}

/** A thin progress bar; value is a fraction (1 = full). Colours follow the health bands: amber from 70%, red above 95%. */
export function Meter({ value, className = "", tone }: { value: number | null | undefined; className?: string; tone?: "auto" | "indigo" | "slate" }) {
  const v = value ?? 0;
  const w = Math.max(2, Math.min(100, v * 100));
  const color = tone === "indigo" ? "bg-indigo-500" : tone === "slate" ? "bg-slate-400"
    : v > 0.95 ? "bg-rose-500" : v >= 0.7 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-slate-900/[0.07] ${className}`}>
      <div className={`h-full rounded-full ${color} transition-[width] duration-300`} style={{ width: `${w}%` }} />
    </div>
  );
}

/** A small "Show details" toggle that reveals its children below. `openWhen` opens it each time it turns true. */
export function Disclosure({ label, children, defaultOpen = false, openWhen = false, count, className = "" }: { label: ReactNode; children: ReactNode; defaultOpen?: boolean; openWhen?: boolean; count?: number; className?: string }) {
  const [open, setOpen] = useState(defaultOpen || openWhen);
  useEffect(() => { if (openWhen) setOpen(true); }, [openWhen]);
  return (
    <div className={className}>
      <button
        type="button"
        className="group flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left text-[13px] font-medium text-slate-700 hover:text-slate-900"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <svg width="14" height="14" viewBox="0 0 12 12" className={`shrink-0 text-slate-600 transition-transform group-hover:text-slate-600 ${open ? "rotate-90" : ""}`}><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <span className="min-w-0 flex-1">{label}</span>
        {count !== undefined && <span className="rounded-full bg-slate-100 px-1.5 text-[11px] text-slate-600">{count}</span>}
      </button>
      {open && <div className="sc-rise pb-2 pl-6 pt-1">{children}</div>}
    </div>
  );
}

/** Segmented control for a handful of choices. */
export function Segmented<T extends string>({ options, value, onChange, className = "", size = "sm" }: {
  options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; className?: string; size?: "sm" | "xs";
}) {
  return (
    <div className={`inline-flex rounded-xl bg-slate-900/[0.05] p-0.5 ring-1 ring-inset ring-white/50 ${className}`} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          onClick={() => onChange(o.value)}
          className={`rounded-[10px] font-medium transition-all duration-200 ${size === "xs" ? "min-h-6 px-2 py-0.5 text-[11px]" : "min-h-6 whitespace-nowrap px-2.5 py-1 text-xs sm:px-3 max-[380px]:whitespace-normal"} ${o.value === value ? "bg-white/90 text-slate-900 shadow-[0_1px_3px_rgba(30,27,75,0.12)]" : "text-slate-600 hover:bg-slate-100 hover:text-slate-800"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The opening page of a panel tab: what each tool answers, in a sentence, before any form is shown. */
export function TaskList({ intro, children }: { intro: ReactNode; children: ReactNode }) {
  return (
    <div className="px-4 pb-4 pt-4">
      <p className="text-[13px] leading-relaxed text-slate-600">{intro}</p>
      <ul className="mt-2 divide-y divide-slate-200">{children}</ul>
    </div>
  );
}

export function Task({ title, text, onOpen, children }: { title: string; text: string; onOpen: () => void; children?: ReactNode }) {
  return (
    <li className="py-1.5">
      <button type="button" className="group flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-slate-50" onClick={onOpen}>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-slate-900 group-hover:text-indigo-700">{title}</span>
          <span className="mt-0.5 block text-xs leading-relaxed text-slate-600">{text}</span>
        </span>
        <svg width="14" height="14" viewBox="0 0 12 12" className="shrink-0 text-slate-600 group-hover:text-indigo-600" aria-hidden><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {children && <div className="flex gap-2 px-2 pb-2">{children}</div>}
    </li>
  );
}

/** A change, coloured by whether it is good: lower is better unless higherIsBetter. */
export function Delta({ value, text, higherIsBetter = false }: { value: number | null | undefined; text: ReactNode; higherIsBetter?: boolean }) {
  if (value === null || value === undefined || value === 0) return <span className="text-slate-600">{value === 0 ? "no change" : text}</span>;
  const good = higherIsBetter ? value > 0 : value < 0;
  // an increase carries its "+" in text too, not only in colour (text built with signed() already has it)
  const plus = value > 0 && !(typeof text === "string" && /^[+±−-]/.test(text));
  return <span className={`whitespace-nowrap font-medium tabular-nums ${good ? "text-emerald-700" : "text-rose-700"}`}>{plus ? "+" : ""}{text}</span>;
}

/** A coloured dot with a short label. */
export function Dot({ tone, children }: { tone: "green" | "amber" | "red" | "slate" | "indigo"; children?: ReactNode }) {
  const c = { green: "bg-emerald-500", amber: "bg-amber-500", red: "bg-rose-500", slate: "bg-slate-300", indigo: "bg-indigo-500" }[tone];
  return <span className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 shrink-0 rounded-full ${c}`} />{children}</span>;
}

/** Muted helper text. */
export function Muted({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={`text-xs leading-relaxed text-slate-600 ${className}`}>{children}</p>;
}

/** A panel block with a small heading. */
export function Block({ title, right, children, className = "" }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`px-4 py-3.5 ${className}`}>
      {(title || right) && (
        <div className="mb-2.5 flex items-center justify-between gap-2">
          {title && <h3 className="text-[13px] font-semibold text-slate-900">{title}</h3>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}
