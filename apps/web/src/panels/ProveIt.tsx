// "Calculation details": the run written out as a worksheet. Each figure shows its arithmetic with the numbers in place, where its
// inputs come from, and whether plain arithmetic here gives the same answer as the engine.
import { useEffect, useMemo, useState } from "react";
import { setState, select, toast, useStore } from "../store";
import { buildProof, proofMarkdown, type ProofLine } from "../proveit";
import { GLASS, Segmented } from "../components/kit";
import { Icon } from "../components/Icon";
import { Button, VerdictBadge } from "../components/ui";
import { copyText, download } from "../format";
import { showWhy } from "../store";

function Mark({ ok }: { ok: boolean | null }) {
  if (ok === null) return <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[10px] text-slate-600" title="Shown with its formula and inputs">i</span>;
  return ok
    ? <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-[10px] font-bold text-emerald-700" title="Re-checked: matches the engine">✓</span>
    : <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-rose-100 text-[10px] font-bold text-rose-700" title="Re-checked: differs from the engine">!</span>;
}

function Line({ l }: { l: ProofLine }) {
  return (
    <li className="flex items-start gap-2.5 py-2">
      {l.input ? <span className="mt-0.5 h-4 w-4 shrink-0" /> : <Mark ok={l.ok} />}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[13px] font-medium text-slate-800">{l.label}</span>
          {l.pv ? (
            <button className="shrink-0 rounded text-[13px] font-semibold tabular-nums text-slate-900 hover:text-indigo-700" onClick={() => showWhy(l.pv!)} title="Open the full derivation">{l.value}</button>
          ) : <span className="shrink-0 text-[13px] font-semibold tabular-nums text-slate-900">{l.value}</span>}
        </div>
        <div className="mt-0.5 break-words font-mono text-[11px] leading-relaxed text-slate-600">{l.expr}</div>
        {l.source && <div className="mt-0.5 truncate text-[10px] text-slate-600" title={l.source}>{l.source}</div>}
      </div>
    </li>
  );
}

export function ProveItPanel() {
  const open = useStore((s) => s.prove);
  const arch = useStore((s) => s.overlay?.arch ?? s.arch);
  const r = useStore((s) => s.overlay?.result ?? s.result);
  const overlay = useStore((s) => s.overlay);
  const [filter, setFilter] = useState<"all" | "totals">("all");
  const conf = useStore((s) => (s.overlay ? null : s.confidence?.value ?? null));
  const p = useMemo(() => (open ? buildProof(arch, r, conf) : null), [open, arch, r, conf]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setState({ prove: false }); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!open || !p) return null;
  const close = () => setState({ prove: false });
  const groups = filter === "totals" ? p.groups.filter((g) => g.title === "Totals" || g.title === "Workload" || g.title === "Confidence") : p.groups;
  const md = () => proofMarkdown(arch, r, p);
  const all = p.checked > 0 && p.matched === p.checked;
  return (
    <div className="sc-fade fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/15 p-4 print:hidden" onMouseDown={close}>
      <div role="dialog" aria-modal="true" aria-labelledby="proveit-title" className={`sc-pop mt-12 w-full max-w-2xl overflow-hidden rounded-2xl ${GLASS} !bg-white/[0.96]`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-start gap-3 border-b border-slate-200 px-5 py-4">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700"><Icon name="proof" size={22} /></span>
          <div className="min-w-0 flex-1">
            <h2 id="proveit-title" className="text-base font-semibold text-slate-900">Calculation details</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
              All figures of {overlay ? <b>{overlay.label}</b> : "this design"}, calculated with the numbers in place. Each one is recalculated here with plain arithmetic, separately from the engine.
            </p>
          </div>
          <button className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-700" onClick={close} aria-label="Close"><Icon name="close" size={16} /></button>
        </div>

        <div className="flex flex-wrap items-center gap-3 px-5 py-3">
          <div data-tour="proof-score" className={`flex items-center gap-2 rounded-xl px-3 py-2 ${all ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900"}`}>
            <span className="text-lg font-semibold tabular-nums">{p.matched}/{p.checked}</span>
            <span className="text-xs leading-tight">figures recalculated<br />{all ? "and all match" : "match"}</span>
          </div>
          {p.documented > 0 && <span className="text-xs text-slate-600">{p.documented} more shown with formula and inputs</span>}
          <span className="ml-auto"><VerdictBadge verdict={r.verdict} /></span>
        </div>

        <div className="flex items-center justify-between gap-2 px-5 pb-2">
          <Segmented size="xs" value={filter} onChange={setFilter} options={[{ value: "all", label: "Every figure" }, { value: "totals", label: "Totals only" }]} />
          <div className="flex gap-1">
            <Button size="xs" variant="ghost" onClick={async () => { const ok = await copyText(md()); toast(ok ? "Worksheet copied as Markdown." : "Copy was blocked by the browser.", ok ? "info" : "error"); }}>Copy</Button>
            <Button size="xs" variant="ghost" onClick={() => download(`${(arch.name ?? arch.id).replace(/[^a-z0-9_-]+/gi, "_")}-worksheet.md`, md(), "text/markdown")}>Download</Button>
          </div>
        </div>

        <div className="sc-scroll max-h-[62vh] overflow-y-auto px-5 pb-5">
          {groups.map((g) => (
            <section key={g.title} className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-1">
              <div className="flex items-baseline justify-between gap-2 pt-2.5">
                {g.nodeId ? (
                  <button className="text-left text-[13px] font-semibold text-slate-900 hover:text-indigo-700" onClick={() => { select({ kind: "node", id: g.nodeId! }); close(); }}>{g.title}</button>
                ) : <span className="text-[13px] font-semibold text-slate-900">{g.title}</span>}
                {g.subtitle && <span className="truncate text-[11px] text-slate-600">{g.subtitle}</span>}
              </div>
              <ul className="divide-y divide-slate-100">{g.lines.map((l, i) => <Line key={i} l={l} />)}</ul>
            </section>
          ))}
          <p className="mt-4 text-[11px] leading-relaxed text-slate-600">Run {r.runId} · {r.profile} profile · {r.priceBookVersion} · {r.engineVersion}. Change any input or component and reopen this to check the new numbers.</p>
        </div>
      </div>
    </div>
  );
}
