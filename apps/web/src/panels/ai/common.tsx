import { getType } from "@systemcraft/knowledge";
import { humanTiers } from "../../format";
import { Fragment, type ReactNode } from "react";
import type { AiLabel, AiNotice, DecisionReport, GroundingReport, PValue, TokenRef, Usage } from "@systemcraft/shared";
import { Badge, Button, InfoNote, VerdictBadge } from "../../components/ui";
import { getState, openAiRun, setState, showWhy, useStore } from "../../store";
import { fmt, signed } from "../../format";

/** The failed check of an option, as a person would say it. */
const STOP_WORD: Record<string, string> = { capacity: "too much traffic for a component", drain: "a backlog that clears too late", budget: "over the budget", latency: "too slow", limits: "over an AWS limit" };

export function useServer() {
  const server = useStore((s) => s.server);
  const online = server.status === "online";
  return { server, online };
}

const openAiSettings = () => setState({ aiSettingsOpen: true });
const SETTINGS_LINK = "ml-1 whitespace-nowrap font-semibold underline underline-offset-2";

/** Above the AI features: how to get answers written by AI, while there is no key or while AI is paused. */
export function AiStatus() {
  const { server } = useServer();
  const hasKey = useStore((s) => s.hasAiKey);
  if (server.status !== "online") return null;
  if (server.health.llm?.mode === "off") return <InfoNote tone="amber">AI is paused on this server for now. Answers come from code.</InfoNote>;
  if (!hasKey) return <InfoNote>Answers come from code. Add your Anthropic API key to have them written by AI.<button type="button" className={SETTINGS_LINK} onClick={openAiSettings}>Add API key</button></InfoNote>;
  return null;
}

/** Beside an answer: why the model did not write it, or not all of it. AiStatus already says so without a key or when paused. */
export function NoticeNote({ notice }: { notice: AiNotice | undefined }) {
  if (!notice || notice.code === "no_key" || notice.code === "paused") return null;
  return <InfoNote tone="amber">{notice.message} This answer comes from code.{["key_refused", "limit", "model"].includes(notice.code) && <button type="button" className={SETTINGS_LINK} onClick={openAiSettings}>AI settings</button>}</InfoNote>;
}

export function LabelBadge({ label }: { label: AiLabel | "client" }) {
  if (label === "llm") return <Badge tone="violet">Written by AI</Badge>;
  if (label === "baseline") return <Badge tone="blue">Calculated without AI</Badge>;
  if (label === "client") return <Badge tone="slate">Calculated in your browser</Badge>;
  return <Badge tone="slate">Written without AI</Badge>;
}

export function GroundingBadge({ g }: { g: GroundingReport | undefined }) {
  if (!g) return null;
  const retries = Math.max(0, g.attempts - 1);
  return (
    <Badge tone={g.ok ? "green" : "red"} className="gap-1" >
      {g.attempts === 0 ? "every figure checked" : <>grounding {g.ok ? "passed" : "blocked"} · {g.attempts} attempt{g.attempts === 1 ? "" : "s"}</>}{retries ? ` (${g.violations.length} violations caught)` : ""}
    </Badge>
  );
}

export function Violations({ g }: { g: GroundingReport | undefined }) {
  if (!g || g.violations.length === 0) return null;
  return (
    <div className="mt-1 text-[11px] text-slate-600">
      Blocked before display:{" "}
      {g.violations.map((v, i) => <code key={i} className="mr-1 rounded bg-red-50 px-1 text-red-700 line-through" title={v.rule}>{v.token}</code>)}
    </div>
  );
}

export function UsageLine({ u }: { u?: Usage }) {
  if (!u) return null;
  return <span className="text-[10px] text-slate-600">{u.inputTokens.toLocaleString()} in / {u.outputTokens.toLocaleString()} out tokens · ${u.usd.toFixed(4)}</span>;
}

export function LedgerButton({ id }: { id: string | undefined | null }) {
  const { online } = useServer();
  if (!id || !online) return null;
  return <Button size="xs" variant="ghost" onClick={() => openAiRun(id)} title={`AI run ${id}`}>How this was checked</Button>;
}

// ---------- tiny safe Markdown renderer: paragraphs, bold, italic, bullet lists; never raw HTML ----------
function tokenClick(t: TokenRef) {
  if (!t.figure) return;
  const cur = getState().result;
  const f = t.run && cur.runId === t.run ? cur.figures[t.figure] : undefined;
  const pv: PValue = f ?? {
    id: t.figure, value: t.value ?? null, unit: t.unit ?? "", state: (t.state as PValue["state"]) ?? "OK",
    formula: "(figure of a server-side engine run; open How this was checked for its inputs)", inputs: {}, source: `engine run ${t.run ?? "?"}`, runId: t.run ?? "?",
  };
  showWhy(pv);
}

const INLINE = /\*\*(.+?)\*\*|\{\{\s*([^{}]+?)\s*\}\}|\*(?=\S)([^*]+?)\*|(?<![A-Za-z0-9])_(?=\S)([^_]+?)_(?![A-Za-z0-9])/g;

function inline(text: string, tokens: Record<string, TokenRef> | undefined, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const id = `${key}-${k++}`;
    if (m[1] !== undefined) out.push(<strong key={id}>{inline(m[1], tokens, id)}</strong>);
    else if (m[2] !== undefined) {
      const t = tokens?.[m[2]];
      if (t) {
        out.push(t.figure
          ? <button key={id} type="button" className="rounded-sm font-medium text-blue-800 underline decoration-dotted underline-offset-2 hover:bg-blue-50" title={`${t.figure}${t.run ? ` · ${t.run}` : ""}`} onClick={() => tokenClick(t)}>{t.text}</button>
          : <span key={id} className="font-medium">{humanTiers(t.text)}</span>);
      } else out.push(<code key={id} className="rounded bg-amber-50 px-0.5 text-amber-800">{m[2]}</code>);
    } else if (m[3] !== undefined) out.push(<em key={id}>{inline(m[3], tokens, id)}</em>);
    else if (m[4] !== undefined) out.push(<em key={id}>{inline(m[4], tokens, id)}</em>);
    last = at + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text, tokens, className = "" }: { text: string; tokens?: Record<string, TokenRef>; className?: string }) {
  const blocks: ({ kind: "p"; lines: string[] } | { kind: "ul"; items: string[] })[] = [];
  // price ids ("sql_medium") are written as people read them; figure tokens are left alone
  const readable = (text ?? "").split(/(\{\{[^{}]*\}\})/).map((x, i) => (i % 2 ? x : humanTiers(x))).join("");
  for (const raw of readable.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const cur = blocks[blocks.length - 1];
    if (!line.trim()) { blocks.push({ kind: "p", lines: [] }); continue; }
    if (bullet) {
      if (cur?.kind === "ul") cur.items.push(bullet[1]);
      else blocks.push({ kind: "ul", items: [bullet[1]] });
      continue;
    }
    const plain = line.replace(/^#{1,6}\s+/, "");
    if (cur?.kind === "p") cur.lines.push(plain);
    else blocks.push({ kind: "p", lines: [plain] });
  }
  return (
    <div className={`space-y-2 text-sm leading-relaxed text-slate-800 ${className}`}>
      {blocks.map((b, i) => b.kind === "ul"
        ? <ul key={i} className="list-disc space-y-0.5 pl-5">{b.items.map((it, j) => <li key={j}>{inline(it, tokens, `${i}-${j}`)}</li>)}</ul>
        : b.lines.length ? <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && " "}{inline(l, tokens, `${i}-${j}`)}</Fragment>)}</p> : null)}
    </div>
  );
}

/** AI prose: the Markdown with clickable tokens when every token resolves, otherwise the server's rendered copy. */
export function AiProse({ markdown, rendered, tokens }: { markdown?: string; rendered: string; tokens?: Record<string, TokenRef> }) {
  const keys = markdown ? [...markdown.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]) : [];
  const ok = markdown && tokens && keys.every((k) => tokens[k]);
  return ok ? <Markdown text={markdown!} tokens={tokens} /> : <Markdown text={rendered} />;
}

// ---------- decision report card ----------
export function DecisionReportCard({ report }: { report: DecisionReport }) {
  const opts = report.options ?? [];
  return (
    <>
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left">
            <th className="bg-slate-50 px-2 py-1" />
            {opts.map((o) => (
              <th key={o} className={`px-2 py-1 align-bottom ${report.recommended === o ? "bg-emerald-100" : "bg-slate-50"}`}>
                <div className="font-semibold text-slate-800">{humanTiers(report.labels?.[o] ?? o)}</div>
                {report.recommended === o && <Badge tone="green">recommended</Badge>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-slate-200">
            <td className="px-2 py-1 text-slate-600">Verdict</td>
            {opts.map((o) => <td key={o} className={`px-2 py-1 ${report.recommended === o ? "bg-emerald-50" : ""}`}>{report.verdicts?.[o] ? <VerdictBadge verdict={report.verdicts[o]} /> : "—"}</td>)}
          </tr>
          {(report.rows ?? []).map((r) => (
            <tr key={r.figure} className="border-t border-slate-200 align-top">
              <td className="px-2 py-1 text-slate-600" title={r.figure}>{humanTiers(r.label)}</td>
              {opts.map((o) => {
                const v = r.values?.[o];
                const a = r.against?.[o];
                return (
                  <td key={o} className={`px-2 py-1 tabular-nums ${report.recommended === o ? "bg-emerald-50" : ""}`}>
                    {v ? fmt(v.value, v.unit, "auto", true, v.state) : "—"}
                    {a && a.direction !== "n/a" && a.delta !== null && o !== opts[0] && (
                      <div className={`text-[10px] ${a.direction === "same" ? "text-slate-600" : "text-slate-600"}`}>
                        {a.direction === "up" ? "▲" : a.direction === "down" ? "▼" : "="} {signed(a.delta, v?.unit ?? "")}
                      </div>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
          {Object.values(report.limiting ?? {}).some(Boolean) && (
            <tr className="border-t border-slate-200 align-top">
              <td className="px-2 py-1 text-slate-600">Limiting factor</td>
              {opts.map((o) => <td key={o} className={`px-2 py-1 text-red-700 ${report.recommended === o ? "bg-emerald-50" : ""}`}>{report.limiting?.[o] ? STOP_WORD[report.limiting[o]!.split(":")[0]] ?? report.limiting[o] : "nothing"}</td>)}
            </tr>
          )}
          {Object.keys(report.profiles ?? {}).length > 0 && (
            <tr className="border-t border-slate-200 align-top">
              <td className="px-2 py-1 text-slate-600">Profiles</td>
              {opts.map((o) => (
                <td key={o} className={`px-2 py-1 ${report.recommended === o ? "bg-emerald-50" : ""}`}>
                  {(report.profiles[o] ?? []).map((p) => (
                    <div key={p.node} className="mb-1">
                      <div className="font-medium">{p.label ?? p.node} <span className="text-slate-600">{getType(p.type)?.label ?? p.type}</span></div>
                      {Object.entries(p.attributes).map(([k, v]) => <div key={k} className="text-[10px] text-slate-600">{k.replace(/_/g, " ")}: {v.replace(/_/g, " ")}</div>)}
                    </div>
                  ))}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
    {report.basis && <p className="text-xs leading-relaxed text-slate-600">{report.basis}</p>}
    </>
  );
}
