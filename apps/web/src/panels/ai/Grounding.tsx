import { useEffect, useState, type ReactNode } from "react";
import { api, errorText, type AiRunResponse, type Fixture, type GroundingCheckResponse } from "../../api";
import { openAiRun, useStore } from "../../store";
import { Badge, Button, ErrorNote, InfoNote, Modal, Spinner } from "../../components/ui";
import { Disclosure } from "../../components/kit";
import { useServer } from "./common";

/** Prose with violation tokens highlighted at their reported indices (falls back to text search). */
function Highlighted({ prose, violations }: { prose: string; violations: GroundingCheckResponse["violations"] }) {
  const spans: { start: number; end: number; kind: string }[] = [];
  for (const v of violations) {
    let start = v.index >= 0 && prose.substr(v.index, v.token.length) === v.token ? v.index : prose.indexOf(v.token);
    if (start < 0) continue;
    if (spans.some((s) => start < s.end && start + v.token.length > s.start)) {
      const next = prose.indexOf(v.token, start + 1);
      if (next < 0) continue;
      start = next;
    }
    spans.push({ start, end: start + v.token.length, kind: v.kind });
  }
  spans.sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let pos = 0;
  spans.forEach((s, i) => {
    if (s.start < pos) return;
    out.push(prose.slice(pos, s.start));
    out.push(<mark key={i} className="rounded bg-red-200 px-0.5 text-red-900" title={s.kind}>{prose.slice(s.start, s.end)}</mark>);
    pos = s.end;
  });
  out.push(prose.slice(pos));
  return <div className="whitespace-pre-wrap rounded bg-slate-50 p-2 text-sm leading-relaxed">{out}</div>;
}

function CheckResult({ prose, res }: { prose: string; res: GroundingCheckResponse }) {
  return (
    <div className="mt-2 space-y-1">
      <div className="flex items-center gap-2">
        {res.ok ? <Badge tone="green">Passed: every number comes from the engine</Badge> : <Badge tone="red">Blocked: {res.violations.length} number{res.violations.length === 1 ? "" : "s"} or claim{res.violations.length === 1 ? "" : "s"} the engine did not produce</Badge>}
      </div>
      <Highlighted prose={prose} violations={res.violations} />
      {res.violations.length > 0 && (
        <div className="flex flex-wrap gap-1 text-[11px]">
          {res.violations.map((v, i) => <code key={i} title={v.kind} className="rounded bg-red-50 px-1 text-red-700">{v.token}</code>)}
        </div>
      )}
      {res.violations.some((v) => v.rule) && <div className="text-[11px] text-slate-600">Rules: {[...new Set(res.violations.map((v) => v.rule).filter(Boolean))].join(", ")}</div>}
      {res.rendered && <div className="text-xs text-slate-600"><span className="font-semibold">As shown:</span> <span className="whitespace-pre-wrap">{res.rendered}</span></div>}
    </div>
  );
}

function GroundingDemo() {
  const { online } = useServer();
  const [fixtures, setFixtures] = useState<Fixture[] | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, GroundingCheckResponse | { error: string } | "busy">>({});
  const [free, setFree] = useState("The database costs $812 a month, about forty percent of the budget.");
  const [freeRes, setFreeRes] = useState<GroundingCheckResponse | { error: string } | "busy" | null>(null);

  useEffect(() => {
    if (!online) return;
    api.fixtures().then(setFixtures).catch((e) => setLoadErr(errorText(e)));
  }, [online]);

  const replay = async (f: Fixture) => {
    setResults((r) => ({ ...r, [f.id]: "busy" }));
    try { const res = await api.groundingCheck(f.prose); setResults((r) => ({ ...r, [f.id]: res })); }
    catch (e) { setResults((r) => ({ ...r, [f.id]: { error: errorText(e) } })); }
  };
  const check = async () => {
    setFreeRes("busy");
    try { setFreeRes(await api.groundingCheck(free)); } catch (e) { setFreeRes({ error: errorText(e) }); }
  };

  if (!online) return <div className="p-3"><InfoNote tone="amber">The check runs on the SystemCraft server, which is unreachable.</InfoNote></div>;
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-slate-200 p-2">
        <div className="mb-1 text-sm font-medium">Try it: write a sentence with a number</div>
        <textarea aria-label="Text to check" className="h-24 w-full rounded-lg border border-slate-300 p-2 text-sm" value={free} onChange={(e) => setFree(e.target.value)} />
        <Button size="xs" variant="primary" disabled={freeRes === "busy" || !free.trim()} onClick={check}>Check my text</Button>
        {freeRes === "busy" && <Spinner />}
        {freeRes && freeRes !== "busy" && ("error" in freeRes ? <ErrorNote>{freeRes.error}</ErrorNote> : <CheckResult prose={free} res={freeRes} />)}
      </div>
      <Disclosure label="Examples of blocked and accepted text" count={fixtures?.length}>
      <div className="space-y-2">
      {loadErr && <ErrorNote>{loadErr}</ErrorNote>}
      {!fixtures && !loadErr && <Spinner label="Loading examples…" />}
      {fixtures?.map((f) => {
        const r = results[f.id];
        return (
          <div key={f.id} className="rounded-lg border border-slate-200 p-2">
            <div className="flex flex-wrap items-center gap-2">
                            <Badge tone={f.expectOk ? "green" : "red"}>{f.expectOk ? "should pass" : "should be blocked"}</Badge>
              <Button size="xs" className="ml-auto" disabled={r === "busy"} onClick={() => replay(f)}>Check it</Button>
            </div>
            {f.why && <div className="mt-1 text-[11px] text-slate-600">Rule {f.why}</div>}
            {!r && <div className="mt-1 whitespace-pre-wrap text-xs text-slate-600">{f.prose}</div>}
            {!r && f.result && <div className="text-[11px] text-slate-600">last result: {f.result.ok ? "passed" : "blocked"}</div>}
            {r === "busy" && <Spinner />}
            {r && r !== "busy" && ("error" in r ? <ErrorNote>{r.error}</ErrorNote> : (
              <>
                <CheckResult prose={f.prose} res={r} />
                <div className="text-[11px] text-slate-600">{r.ok === f.expectOk ? "✓ matches the expected outcome" : "✗ differs from the expected outcome"}</div>
              </>
            ))}
          </div>
        );
      })}
      </div>
      </Disclosure>
    </div>
  );
}

/** What the model wrote is kept as it came, figures it made up included, so a reply that the gate turned down says so. */
export function replyRefused(steps: AiRunResponse["steps"], at: number): boolean {
  const flag = (d: unknown, k: string) => (typeof d === "object" && d !== null ? (d as Record<string, unknown>)[k] : undefined);
  if (steps[at].kind === "llm_plans") return flag(steps[at].data, "gate") === false;
  if (steps[at].kind !== "llm_reply" && steps[at].kind !== "llm_explanation") return false;
  const after = steps.slice(at + 1), to = after.findIndex((s) => s.kind === steps[at].kind), own = to < 0 ? after : after.slice(0, to);
  const gate = own.find((s) => s.kind === "gate");
  if (gate) return flag(gate.data, "ok") === false;
  const draft = own.find((s) => s.kind === "draft");
  return draft ? flag(draft.data, "rationaleGate") === false : own.some((s) => s.kind === "template");
}

/** How one answer was checked: what is done, each recorded step, and the check itself to try. GET /api/ai-runs/:id. */
export function AiRunDrawer() {
  const id = useStore((s) => s.aiRun);
  const [data, setData] = useState<AiRunResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let cancel = false;
    setData(null); setErr(null);
    api.aiRun(id).then((r) => { if (!cancel) setData(r); }).catch((e) => { if (!cancel) setErr(errorText(e)); });
    return () => { cancel = true; };
  }, [id]);
  return (
    <Modal open={!!id} onClose={() => openAiRun(null)} title="How this was checked" wide>
      <p className="mb-3 text-sm leading-relaxed text-slate-700">The engine calculates every figure, and each answer is checked before you see it. A figure that the engine did not calculate blocks the answer. These are the recorded steps of this one.</p>
      {err && <ErrorNote>{err}</ErrorNote>}
      {!data && !err && <Spinner label="Loading…" />}
      {data && (
        <div className="space-y-2">
          <div className="text-xs text-slate-600">{data.steps.length} steps, record <code>{id}</code></div>
          <ol className="space-y-2">
            {data.steps.map((s, at) => (
              <li key={s.seq} className="rounded-lg border border-slate-200">
                <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-2 py-1 text-xs">
                  <span className="font-semibold">#{s.seq}</span><Badge tone="blue">{s.kind}</Badge>{replyRefused(data.steps, at) && <Badge tone="red">blocked, not shown as an answer</Badge>}
                  <span className="ml-auto text-slate-600">{new Date(s.at).toLocaleTimeString()}</span>
                </div>
                <pre tabIndex={0} aria-label="What this step recorded" role="region" className="max-h-60 overflow-auto whitespace-pre-wrap break-words p-2 font-mono text-[10px] text-slate-700">{typeof s.data === "string" ? s.data : JSON.stringify(s.data, null, 2)}</pre>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="mt-4 border-t border-slate-200 pt-2"><Disclosure label="Try the check on your own text"><GroundingDemo /></Disclosure></div>
    </Modal>
  );
}
