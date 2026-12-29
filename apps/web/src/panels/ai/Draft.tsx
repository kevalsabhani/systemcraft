// AI first draft: requirement → POST /api/ai/draft → DraftResponse. Stated values carry the quote they came from;
// everything else is marked "assumed". The engineer confirms (and may edit) before the draft reaches the canvas.
// Offline, the engine's parser + fixed templates draft in the browser (label "template").
import { useRef, useState } from "react";
import type { Architecture, DraftFormField, DraftResponse } from "@systemcraft/shared";
import { assumedSettings, draftSizingNote } from "@systemcraft/engine";
import { api, errorText, isOffline } from "../../api";
import { clone, go, loadOwn, normalizeArch, setState, toast } from "../../store";
import { Badge, Button, ErrorNote, InfoNote, NumInput, Spinner, VerdictBadge } from "../../components/ui";
import { Num } from "../../components/Num";
import { inBackground } from "../../background";
import { LabelBadge, AiStatus, NoticeNote, LedgerButton, Markdown, useServer } from "./common";

const EXAMPLE = "A flash-sale checkout serving 2,000 requests per second, 80% reads, with 10x peaks for 30 minutes. Keep it under $3,000 a month.";

const FIELDS: Record<string, { label: string; nullable?: boolean; apply: (a: Architecture, v: number | null) => void }> = {
  rps: { label: "Normal rate (requests/s)", apply: (a, v) => { if (v !== null) a.workload.rps = v; } },
  readPct: { label: "Read share (%)", apply: (a, v) => { if (v !== null) a.workload.readRatio = v / 100; } },
  payloadKb: { label: "Payload (KB)", apply: (a, v) => { if (v !== null) a.workload.avgPayloadKB = v; } },
  peakMultiplier: { label: "Peak multiplier", apply: (a, v) => { if (v !== null) a.workload.peakMultiplier = v; } },
  budget: { label: "Budget ($/month)", nullable: true, apply: (a, v) => { a.constraints.budgetMonthlyUSD = v; } },
  maxLatencyMs: { label: "Latency limit (ms)", nullable: true, apply: (a, v) => { a.constraints.maxLatencyMs = v; } },
  peakDurationMin: { label: "Peak length (min)", apply: (a, v) => { if (v !== null) { a.workload.peakDurationMin = v; delete a.workload.peakHoursPerDay; } } },
  cacheHitPct: { label: "Reads the cache answers (%)", apply: (a, v) => { if (v !== null) for (const n of a.nodes) if (n.config.cacheHitRatio !== undefined) n.config.cacheHitRatio = Math.min(1, Math.max(0, v / 100)); } },
  storageGb: { label: "Storage, each store (GB)", apply: (a, v) => { if (v !== null) for (const n of a.nodes) if (n.config.storageGb !== undefined) n.config.storageGb = Math.max(0, v); } },
  peaksPerMonth: { label: "Peaks a month", apply: (a, v) => { if (v !== null) { a.workload.peaksPerMonth = v; delete a.workload.peakHoursPerDay; } } },
  completionWindowMin: { label: "Completion window (min)", apply: (a, v) => { if (v !== null) a.workload.completionWindowMin = v; } },
};

type Draft = Omit<DraftResponse, "aiRunId" | "label"> & { aiRunId?: string; label: DraftResponse["label"] };

async function offlineDraft(requirement: string): Promise<Draft> {
  // the same sizing as the server: within the stated limits, then the Architect when sizing alone cannot meet them
  const { t, fin } = await inBackground("draft", "draft", requirement);
  const form: DraftFormField[] = [
    ...t.form.stated.map((s) => ({ field: s.field, value: s.value, quote: s.quote, assumed: false })),
    ...t.form.assumed.map((a) => ({ field: a.field, value: a.value, assumed: true })),
    ...assumedSettings(fin.architecture).filter((x) => !t.form.stated.some((s) => s.field === x.field)).map((x) => ({ ...x, assumed: true })),
  ];
  return { label: "template", template: t.template, form, architecture: fin.architecture, result: fin.result, sizerClaim: fin.sizerClaim, rationale: `Offline draft from the ${t.template} template. ${draftSizingNote(fin.sizerClaim, fin.result, fin.handoff)}`, diagnostics: t.form.diagnostics, handoff: fin.handoff };
}

export function DraftPanel() {
  const { online } = useServer();
  const [req, setReq] = useState("");
  /** the text the draft on screen was made from, whatever is typed since */
  const from = useRef("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [values, setValues] = useState<Record<string, number | null>>({});

  const run = async () => {
    setBusy(true); setErr(null); setNote(null); setDraft(null);
    try {
      let d: Draft;
      if (!online) { d = await offlineDraft(req); setNote("The server is unreachable: drafted in your browser from a fixed template."); }
      else {
        try { d = await api.draft(req); }
        catch (e) {
          if (!isOffline(e)) throw e;
          d = await offlineDraft(req);
          setNote(`Server unavailable (${errorText(e)}): drafted in your browser from a fixed template.`);
        }
      }
      from.current = req;
      setDraft(d);
      setValues(Object.fromEntries(d.form.map((f) => [f.field, f.value])));
    } catch (e) {
      setErr(errorText(e));
    } finally { setBusy(false); }
  };

  const changed = draft ? draft.form.some((f) => (values[f.field] ?? null) !== f.value) : false;

  const confirm = async () => {
    if (!draft) return;
    try {
      let a = normalizeArch(clone(draft.architecture));
      if (changed) {
        for (const f of draft.form) FIELDS[f.field]?.apply(a, values[f.field] ?? null);
        const fin = await inBackground("draft", "resizeDraft", a, from.current);
        a = fin.architecture;
        toast(`Values changed and the draft was re-sized. ${draftSizingNote(fin.sizerClaim, fin.result, fin.handoff)} Review every component before relying on it.`);
      } else toast("Draft loaded onto the canvas. Review every component before relying on it.");
      loadOwn(a);
      go("editor");
      // the draft is the design now: its Summary says whether it works
      setState({ tab: "results", panelOpen: true });
      setDraft(null);
    } catch (e) { setErr(`Could not load the draft: ${errorText(e)}`); }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="text-sm text-slate-600">Describe the system, its traffic and its budget. Figures are taken only from your text, and anything you did not state is marked as assumed. You confirm the values before the design opens.</div>
      <AiStatus />
      <textarea aria-label="Description of the system" className="h-28 w-full rounded-lg border border-slate-300 p-2 text-sm" placeholder={EXAMPLE} value={req} disabled={busy} onChange={(e) => setReq(e.target.value)} />
      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={busy || !req.trim()} onClick={run}>Draft architecture</Button>
        {!req && <Button size="xs" variant="ghost" onClick={() => setReq(EXAMPLE)}>Use example</Button>}
        {busy && <Spinner label="Creating the draft…" />}
      </div>
      {note && <InfoNote tone="amber">{note}</InfoNote>}
      {err && <ErrorNote>{err}</ErrorNote>}
      <NoticeNote notice={draft?.notice} />

      {draft && (
        <div className="space-y-3 rounded-lg border border-slate-300 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">Confirm the workload</span>
            <LabelBadge label={draft.label} />
            {draft.template && <Badge>{draft.template} template</Badge>}
            <span className="ml-auto"><LedgerButton id={draft.aiRunId} /></span>
          </div>
          <table className="w-full text-xs">
            <thead className="text-left text-slate-600"><tr><th className="py-1">Field</th><th>Value</th><th>Source</th></tr></thead>
            <tbody>
              {draft.form.map((f) => {
                const meta = FIELDS[f.field];
                const v = values[f.field] ?? null;
                return (
                  <tr key={f.field} className="border-t border-slate-200 align-top">
                    <td className="py-1 pr-2">{meta?.label ?? f.field}</td>
                    <td className="pr-2">
                      <NumInput label={meta?.label ?? f.field} value={v ?? undefined} min={0} allowEmpty={!!meta?.nullable} placeholder={meta?.nullable ? "none" : undefined} disabled={!meta}
                        onChange={(x) => setValues((s) => ({ ...s, [f.field]: x ?? null }))} />
                      {v !== f.value && <Badge tone="blue" className="ml-1">edited</Badge>}
                    </td>
                    <td className="text-slate-600">
                      {f.assumed ? <Badge tone="amber">assumed</Badge> : <span className="italic">“{f.quote}”</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {draft.diagnostics.length > 0 && (
            <ul className="space-y-0.5 text-xs text-amber-800">{draft.diagnostics.map((d, i) => <li key={i}>⚠ {d.message}{d.fix ? ` Fix: ${d.fix}` : ""}</li>)}</ul>
          )}
          <div className="text-xs text-slate-600">
            {draft.architecture.nodes.length} components: {draft.architecture.nodes.map((n) => n.label ?? n.id).join(", ")}
            {draft.handoff && <>. {draft.handoff.candidates} designs tried, {draft.handoff.verdict === "FEASIBLE" ? "and this is the lowest-cost one that passes" : "and none passes"}</>}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <VerdictBadge verdict={draft.result.verdict} /> <Num pv={draft.result.monthlyCost} /> · slowest route <Num pv={draft.result.latency.mean} />
            {changed && <span className="text-blue-700">(these figures are for the values as drafted; the design is sized again when you load it)</span>}
          </div>
          {draft.rationale && <Markdown text={draft.rationale} className="text-xs" />}
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-2">
            <Button onClick={() => setDraft(null)}>Discard</Button>
            <Button variant="primary" onClick={confirm}>{changed ? "Re-size and load onto canvas" : "Load onto canvas"}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
