// Decision report: POST /api/ai/report {architecture, options: ScenarioRequest[]} → ReportResponse.
// Options are built from legal mutations and a surge level; the scenario panel can also send one here.
import { useMemo, useState } from "react";
import type { Mutation, ScenarioRequest, ScenarioStep } from "@systemcraft/shared";
import { describeMutation, listMutations, mutationId } from "@systemcraft/engine";
import { api, errorText, type ReportResponse } from "../../api";
import { setState, useStore } from "../../store";
import { Button, ErrorNote, InfoNote, Select, Spinner, Toggle } from "../../components/ui";
import { DecisionReportCard, GroundingBadge, LabelBadge, LedgerButton, Markdown, Violations, useServer } from "./common";

export function DecisionReportPanel() {
  const arch = useStore((s) => s.arch);
  const report = useStore((s) => s.report);
  const { online } = useServer();
  const muts = useMemo(() => { try { return listMutations(arch); } catch { return []; } }, [arch]);
  const [level, setLevel] = useState<"1" | "3" | "5" | "10">("3");
  const [picked, setPicked] = useState<string[]>([]);
  const [sizing, setSizing] = useState<ScenarioRequest["sizing"]>("repair");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = (m: Mutation) => (m.kind === "insert_queue" ? `Direct call to queued write: ${describeMutation(m, arch)}` : describeMutation(m, arch));

  const options = (): ScenarioRequest[] => {
    const s: ScenarioStep[] = level === "1" ? [] : [{ kind: "surge", level: Number(level) }];
    const base: ScenarioRequest = { label: level === "1" ? "As is" : `As is, ${level}× surge`, steps: s, sizing };
    return [base, ...picked.map((id) => {
      const m = muts.find((x) => mutationId(x) === id);
      return { label: m ? label(m) : id, steps: [...s, { kind: "mutation" as const, id }], sizing };
    })];
  };

  const run = async () => {
    setBusy(true); setErr(null);
    try { setState({ report: await api.report(arch, options()) }); }
    catch (e) { setErr(errorText(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-3 p-4">
      <div className="text-sm text-slate-600">Compare the current design against up to three alternatives. The engine runs every option; the report's prose cites only those runs.</div>
      {!online && <InfoNote tone="amber">Decision reports are written on the SystemCraft server, which is unreachable. The Scenarios tab runs the same comparisons in your browser.</InfoNote>}
      <div className="flex flex-wrap items-end gap-2 text-xs">
        <label className="text-slate-600">Traffic<br />
          <Select value={level} onChange={setLevel} options={[{ value: "1", label: "The design's own peak" }, { value: "3", label: "3× normal traffic" }, { value: "5", label: "5× normal traffic" }, { value: "10", label: "10× normal traffic" }]} />
        </label>
        <label className="text-slate-600">Sizing<br />
          <Select<ScenarioRequest["sizing"]> value={sizing} onChange={setSizing} options={[{ value: "repair", label: "Smallest change that passes" }, { value: "optimise", label: "Lowest cost that passes" }, { value: "none", label: "Keep today's sizes" }]} />
        </label>
      </div>
      <div className="max-h-48 space-y-0.5 overflow-y-auto rounded-lg border border-slate-200 p-2 text-xs">
        {muts.length === 0 && <div className="text-slate-600">This design allows no change of component types.</div>}
        {muts.map((m) => {
          const id = mutationId(m);
          return (
            <div key={id}>
              <Toggle label={<span className="text-xs">{label(m)}</span>} checked={picked.includes(id)}
                onChange={(v) => setPicked((p) => (v ? (p.length < 3 ? [...p, id] : p) : p.filter((x) => x !== id)))} />
            </div>
          );
        })}
      </div>
      <Button variant="primary" disabled={!online || busy || picked.length === 0} onClick={run}>Generate report ({picked.length + 1} options)</Button>
      {busy && <Spinner label="Running every option and writing the report…" />}
      {err && <ErrorNote>{err}</ErrorNote>}
      {report && <ReportView report={report} />}
    </div>
  );
}

export function ReportView({ report }: { report: ReportResponse }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <LabelBadge label={report.label} /><GroundingBadge g={report.grounding} />
        <span className="ml-auto print:hidden"><LedgerButton id={report.aiRunId} /></span>
      </div>
      <DecisionReportCard report={report.report} />
      <Markdown text={report.rendered} />
      <Violations g={report.grounding} />
      <div className="flex flex-wrap gap-1 text-[10px] text-slate-600">
        runs: {(report.runs ?? []).map((r) => <code key={r.alias} className="rounded bg-slate-100 px-1">{r.alias} {r.runId}</code>)}
      </div>
    </div>
  );
}
