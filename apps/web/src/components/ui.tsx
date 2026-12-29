import { createContext, useContext, useEffect, useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { VERDICT_WORD, verdictStyle } from "../format";
import { Help, type HelpTopic } from "../help";
import { toast } from "../store";

type Variant = "primary" | "secondary" | "ghost" | "danger";
const VARIANT: Record<Variant, string> = {
  primary: "bg-slate-900 text-white hover:bg-slate-800 border-slate-900 shadow-sm shadow-slate-900/10",
  secondary: "bg-white/60 text-slate-700 hover:bg-white border-slate-300 shadow-[0_1px_2px_rgba(30,27,75,0.06)]",
  ghost: "bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900 border-transparent",
  danger: "bg-white/60 text-rose-700 hover:bg-rose-50 border-rose-200",
};

export function Button({ variant = "secondary", size = "sm", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "xs" | "sm" }) {
  const sz = size === "xs" ? "px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-sm";
  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1.5 rounded-lg border font-medium transition-all duration-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 ${sz} ${VARIANT[variant]} ${className}`}
      {...rest}
    />
  );
}

export function Section({ title, right, children, className = "", collapsible, defaultOpen = true }: { title: ReactNode; right?: ReactNode; children: ReactNode; className?: string; collapsible?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = !collapsible || open;
  return (
    <section className={`border-b border-slate-200 px-4 py-3.5 last:border-b-0 ${className}`}>
      <div className={`flex items-center justify-between gap-2 ${shown ? "mb-2" : ""}`}>
        {collapsible ? (
          <button className="flex flex-1 items-center gap-1.5 text-left text-[13px] font-semibold text-slate-900" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            <svg width="12" height="12" viewBox="0 0 12 12" className={`text-slate-600 transition-transform ${open ? "rotate-90" : ""}`}><path d="M4 2.5 7.5 6 4 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            {title}
          </button>
        ) : (
          <h3 className="text-[13px] font-semibold text-slate-900">{title}</h3>
        )}
        {right}
      </div>
      {shown && children}
    </section>
  );
}

export function Badge({ children, tone = "slate", className = "" }: { children: ReactNode; tone?: "slate" | "green" | "amber" | "red" | "blue" | "violet"; className?: string }) {
  const t = {
    slate: "bg-slate-100 text-slate-600 border-transparent",
    green: "bg-emerald-50 text-emerald-700 border-transparent",
    amber: "bg-amber-50 text-amber-800 border-transparent",
    red: "bg-rose-50 text-rose-700 border-transparent",
    blue: "bg-sky-50 text-sky-700 border-transparent",
    violet: "bg-violet-50 text-violet-700 border-transparent",
  }[tone];
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${t} ${className}`}>{children}</span>;
}

export function VerdictBadge({ verdict, size = "sm" }: { verdict: string; size?: "sm" | "lg" }) {
  const sz = size === "lg" ? "gap-1.5 px-2.5 py-1 text-xs" : "gap-1 px-2 py-0.5 text-[11px]";
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full font-semibold ring-1 ring-inset ${sz} ${verdictStyle(verdict)}`} title={verdict}><span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />{VERDICT_WORD[verdict] ?? verdict}</span>;
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sc-fade fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/20 p-6 print:hidden" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined} className={`sc-pop mt-10 w-full ${wide ? "max-w-3xl" : "max-w-xl"} overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_20px_60px_-15px_rgba(15,23,42,0.18)]`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-base font-semibold text-slate-800">{title}</h2>
          <button className="rounded px-2 text-xl leading-none text-slate-600 hover:text-slate-700" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="max-h-[75vh] overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

/** Number input that lets the user type freely and commits only valid numbers. */
export function NumInput({ value, onChange, min, max, step, allowEmpty, placeholder, className = "", disabled, bare, id, label }: {
  value: number | undefined; onChange: (v: number | undefined) => void; min?: number; max?: number; step?: number;
  allowEmpty?: boolean; placeholder?: string; className?: string; disabled?: boolean; bare?: boolean; id?: string; label?: string;
}) {
  const fieldId = useContext(FieldId);
  const [draft, setDraft] = useState(value === undefined ? "" : String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => { if (!focused) setDraft(value === undefined ? "" : String(value)); }, [value, focused]);
  /** why a typed value is not taken, or null */
  const refused = (s: string): string | null => {
    const v = Number(s), f = (n: number) => n.toLocaleString("en-US");
    if (s.trim() === "" || (Number.isFinite(v) && (min === undefined || v >= min) && (max === undefined || v <= max))) return null;
    return `${label ?? "This"} must be ${min !== undefined && max !== undefined ? `from ${f(min)} to ${f(max)}` : min !== undefined ? `${f(min)} or more` : `${f(max!)} or less`}. The old value is kept.`;
  };
  const commit = (s: string) => {
    if (s.trim() === "") { if (allowEmpty) onChange(undefined); return; }
    const v = Number(s);
    if (!Number.isFinite(v)) return;
    if (min !== undefined && v < min) return;
    if (max !== undefined && v > max) return;
    onChange(v);
  };
  const why = focused ? refused(draft) : null;
  return (
    <>
    <input
      type="number"
      id={id ?? fieldId}
      aria-label={label}
      className={bare
        ? `w-16 bg-transparent p-0 text-sm font-semibold tabular-nums text-slate-900 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none ${className}`
        : `w-24 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm tabular-nums transition focus:border-indigo-300 focus:bg-white/90 focus:outline-none focus:ring-2 focus:ring-indigo-200/60 disabled:opacity-60 aria-invalid:border-rose-500 aria-invalid:ring-2 aria-invalid:ring-rose-200 ${className}`}
      value={draft}
      min={min}
      max={max}
      step={step ?? "any"}
      placeholder={placeholder}
      disabled={disabled}
      onFocus={() => setFocused(true)}
      aria-invalid={!!why}
      onBlur={() => { const why = refused(draft); if (why) toast(why, "error"); setFocused(false); setDraft(value === undefined ? "" : String(value)); }}
      onChange={(e) => { setDraft(e.target.value); commit(e.target.value); }}
    />
    {why && <span role="alert" className="absolute z-50 mt-9 w-max max-w-60 rounded-lg bg-rose-700 px-2.5 py-1.5 text-xs font-normal leading-snug text-white shadow-lg">{why}</span>}
    </>
  );
}

/** The id a field gives its control. The label points to it, and stays apart from the (i) beside it. */
export const FieldId = createContext<string | undefined>(undefined);

/** A text input inside a field. */
export function FieldInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input id={useContext(FieldId)} {...props} />;
}

export function Field({ label, hint, children, warn, help }: { label: ReactNode; hint?: ReactNode; children: ReactNode; warn?: ReactNode; help?: HelpTopic }) {
  const id = useId();
  return (
    <div className="mb-3">
      <div className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-slate-600">
        <span className="inline-flex items-center"><label htmlFor={id}>{label}</label>{help && <Help topic={help} />}</span>
        {hint && <span className="font-normal text-slate-600">{hint}</span>}
      </div>
      <FieldId.Provider value={id}>{children}</FieldId.Provider>
      {warn && <div className="mt-0.5 text-[11px] text-amber-700">{warn}</div>}
    </div>
  );
}

export function SliderField({ label, value, onChange, min, max, step, log, format, hint }: {
  label: ReactNode; value: number; onChange: (v: number) => void; min: number; max: number; step?: number; log?: boolean;
  format?: (v: number) => string; hint?: ReactNode;
}) {
  const toSlider = (v: number) => (log ? Math.log10(Math.max(min, Math.min(max, v))) : Math.max(min, Math.min(max, v)));
  const fromSlider = (s: number) => {
    if (!log) return s;
    const raw = Math.pow(10, s);
    const mag = Math.pow(10, Math.max(0, Math.floor(Math.log10(raw)) - 1));
    return Math.round(raw / mag) * mag;
  };
  return (
    <div className="min-w-[150px] flex-1">
      <div className="mb-0.5 flex items-baseline justify-between gap-2 text-xs font-medium text-slate-600">
        <span>{label}</span>
        {hint && <span className="font-normal text-slate-600">{hint}</span>}
      </div>
      <div className="flex items-center gap-2">
        <input
          type="range"
          className="h-1.5 flex-1 accent-indigo-500"
          min={log ? Math.log10(min) : min}
          max={log ? Math.log10(max) : max}
          step={log ? 0.01 : step ?? 1}
          value={toSlider(value)}
          onChange={(e) => onChange(fromSlider(Number(e.target.value)))}
          aria-label={typeof label === "string" ? label : undefined}
        />
        <NumInput value={value} onChange={(v) => v !== undefined && onChange(v)} step={step} className="w-20" />
      </div>
      {format && <div className="text-[11px] text-slate-600">{format(value)}</div>}
    </div>
  );
}

export function Select<T extends string>({ value, onChange, options, className = "", disabled, ariaLabel }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; className?: string; disabled?: boolean; ariaLabel?: string;
}) {
  return (
    <select
      id={useContext(FieldId)}
      aria-label={ariaLabel}
      className={`rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 transition hover:bg-slate-100 focus:border-indigo-300 focus:bg-white/90 focus:outline-none focus:ring-2 focus:ring-indigo-200/60 ${className}`}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as T)}
    >
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Toggle({ label, checked, onChange, hint, help }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; hint?: string; help?: HelpTopic }) {
  const toggle = (
    <label className="inline-flex min-h-6 cursor-pointer items-center gap-2 text-sm text-slate-700" title={hint}>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full bg-slate-200 transition peer-checked:bg-indigo-500 peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-200 after:absolute after:left-0.5 after:h-3.5 after:w-3.5 after:rounded-full after:bg-white after:shadow after:transition peer-checked:after:translate-x-[14px]" aria-hidden />
      {label}
    </label>
  );
  return help ? <span className="inline-flex items-center">{toggle}<Help topic={help} /></span> : toggle;
}

export function Tabs<T extends string>({ tabs, value, onChange, className = "" }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (t: T) => void; className?: string }) {
  return (
    <div className={`flex gap-0.5 overflow-x-auto border-b border-slate-200 ${className}`} role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          className={`whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium ${value === t.id ? "border-indigo-500 text-slate-900" : "border-transparent text-slate-600 hover:text-slate-800"}`}
          onClick={() => onChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-slate-600">
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-200 border-t-indigo-500" />
      {label}
    </span>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800">{children}</div>;
}

export function InfoNote({ children, tone = "blue" }: { children: ReactNode; tone?: "blue" | "amber" | "slate" }) {
  const t = { blue: "border-blue-200 bg-blue-50 text-blue-800", amber: "border-amber-200 bg-amber-50 text-amber-900", slate: "border-slate-200 bg-slate-50 text-slate-700" }[tone];
  return <div className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${t}`}>{children}</div>;
}
