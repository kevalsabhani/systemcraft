// Advisor: one question at a time → POST /api/ai/advisor → AdvisorResponse. The server verifies every number with the
// engine and the grounding gate before it answers; with no LLM it still answers from a template.
import { TOOL } from "../../names";
import { useState } from "react";
import type { AdvisorResponse } from "@systemcraft/shared";
import { api, errorText } from "../../api";
import { setState, useStore } from "../../store";
import { Task } from "../../components/kit";
import { Badge, Button, ErrorNote, InfoNote, Spinner, VerdictBadge } from "../../components/ui";
import { humanTiers, money } from "../../format";
import { AiProse, DecisionReportCard, GroundingBadge, LabelBadge, LedgerButton, NoticeNote, AiStatus, UsageLine, Violations, useServer } from "./common";

const FIXED = [
  "Compare NoSQL for a 3× surge",
  "Add a read replica for a 3× surge",
  "Queue the writes for a 5× surge",
];

type Turn = { question: string; resp: AdvisorResponse };

export function Advisor() {
  const arch = useStore((s) => s.arch);
  const { online } = useServer();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [q, setQ] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const ask = async (question: string) => {
    if (!question.trim() || pending) return;
    setPending(question); setErr(null); setQ("");
    try {
      const resp = await api.advisor(arch, question);
      setTurns((ts) => [{ question, resp }, ...ts]);
    } catch (e) {
      setErr(errorText(e));
    } finally { setPending(null); }
  };

  return (
    <div className="flex h-full flex-col">
      <form className="space-y-2 border-b border-slate-200 p-3" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
        <div className="text-sm text-slate-600">Ask about this design. Every figure in an answer comes from the engine, and is checked before you see it.</div>
        <AiStatus />
        {!online && <InfoNote tone="amber">The Advisor runs on the SystemCraft server, which is unreachable.</InfoNote>}
        <div className="flex gap-2">
          <input
            className="flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
            placeholder={online ? "e.g. Would NoSQL handle this better?" : "Advisor needs the SystemCraft server"}
            value={q}
            disabled={!online || !!pending}
            onChange={(e) => setQ(e.target.value)}
          />
          <Button variant="primary" type="submit" disabled={!online || !!pending || !q.trim()}>Ask</Button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FIXED.map((s) => <Button key={s} size="xs" disabled={!online || !!pending} onClick={() => ask(s)}>{s}</Button>)}
        </div>
      </form>
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {pending && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2">
            <div className="text-xs font-medium text-blue-900">{pending}</div>
            <Spinner label="Calculating and checking every figure…" />
          </div>
        )}
        {err && <ErrorNote>{err}</ErrorNote>}
        {turns.map((t, i) => (
          <div key={i} className="sc-rise rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="mb-1 text-xs font-semibold text-blue-800">Q: {t.question}</div>
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <LabelBadge label={t.resp.label} />
              <GroundingBadge g={t.resp.grounding} />
              <UsageLine u={t.resp.usage} />
              <span className="ml-auto"><LedgerButton id={t.resp.aiRunId} /></span>
            </div>
            {t.resp.notice && <div className="mb-2"><NoticeNote notice={t.resp.notice} /></div>}
            <AiProse markdown={t.resp.markdown} rendered={t.resp.rendered} tokens={t.resp.tokens} />
            <Violations g={t.resp.grounding} />
            {t.resp.report && <div className="mt-2"><DecisionReportCard report={t.resp.report} /></div>}
            {(t.resp.runs ?? []).length > 0 && (
              <details className="mt-2 text-[11px] text-slate-600">
                <summary className="cursor-pointer">{t.resp.runs.length} engine run{t.resp.runs.length === 1 ? "" : "s"} behind this answer</summary>
                <ul className="mt-1 space-y-1">
                  {t.resp.runs.map((r) => (
                    <li key={r.alias} className="flex flex-wrap items-center gap-1.5">
                      <code className="rounded bg-slate-100 px-1">{r.alias}</code>
                      <span>{humanTiers(r.label)}</span>
                      <VerdictBadge verdict={r.verdict} />
                      {r.totalCost !== null && <span>{money(r.totalCost, true)}</span>}
                      {r.failedChecks.map((c) => <Badge key={c} tone="red">{c}</Badge>)}
                      <code className="text-[10px] text-slate-600">{r.runId}</code>
                      {r.mutations.length > 0 && <span className="w-full pl-4 text-slate-600">{r.mutations.join("; ")}</span>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
        {turns.length > 0 && <Button size="xs" variant="ghost" onClick={() => setTurns([])}>Clear answers</Button>}
        <ul className="divide-y divide-slate-200" aria-label="More AI tools">
          <Task title="Set limits from text" text="Paste a requirement, and turn its limits and rules into checks for the lowest-cost search." onOpen={() => setState({ aiTab: "architect", architectText: true })} />
          <Task title={TOOL.report} text="Document a decision with its options and trade-offs." onOpen={() => setState({ aiTab: "report" })} />
        </ul>
      </div>
    </div>
  );
}
