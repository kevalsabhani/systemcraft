// The report: design image, workload, verdict, per-node figures and the price rows used.
// "Print or save as PDF" calls window.print(); print CSS leaves out the rest of the app.
import { useEffect, useState } from "react";
import type { Architecture, EngineResult } from "@systemcraft/shared";
import { tierName } from "@systemcraft/engine";
import { WORKLOAD_DEFAULTS, costBasis, costBasisText } from "@systemcraft/knowledge";
import { getState, reportUrl, toast, useStore } from "../store";
import { Button, VerdictBadge } from "../components/ui";
import { Num } from "../components/Num";
import { CARD, PageFrame } from "../components/PageFrame";
import { captureWhenDrawn } from "../picture";
import { copyText, failsText, gapOf, humanTiers, healthStyle, money, plainNames, today, unfinished } from "../format";

const CHECK_WORD: Record<string, string> = { capacity: "Traffic", drain: "Work in queues", budget: "Budget", latency: "Latency", limits: "AWS limits" };
import { ReportView } from "./ai/Report";
import { numberFormat } from "../format";
import { tierLabel } from "../format";

export function ReportPage() {
  const arch = useStore((s) => s.arch);
  const [img, setImg] = useState<string | null>(null);
  const [imgErr, setImgErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setImg(null); setImgErr(null);
    if (arch.nodes.length) captureWhenDrawn(arch.nodes.length).then((x) => { if (live) setImg(x); }).catch((e) => { if (live) setImgErr((e as Error).message); });
    return () => { live = false; };
  }, [arch]);
  const share = async () => { const url = reportUrl(getState().arch); toast((await copyText(url)) ? "Link copied. Anyone who has it can open this report." : url); };
  return (
    <PageFrame title="Report" actions={<>
      <Button onClick={share}>Copy link</Button>
      <Button variant="primary" onClick={() => window.print()}>Print or save as PDF</Button>
    </>}>
      <div className={`overflow-x-auto p-4 sm:p-8 print:overflow-visible print:border-0 print:p-0 ${CARD}`}>
        {imgErr && <div className="mb-2 text-xs text-amber-700 print:hidden">The design image could not be captured: {imgErr}</div>}
        <ReportBody img={img} />
      </div>
    </PageFrame>
  );
}

function wl(arch: Architecture, r: EngineResult): [string, React.ReactNode][] {
  const w = arch.workload, c = arch.constraints, f = r.figures;
  const dur = w.peakDurationMin ?? (w.peakHoursPerDay !== undefined && w.peaksPerMonth === undefined ? w.peakHoursPerDay * 60 : WORKLOAD_DEFAULTS.peakDurationMin);
  const peaks = w.peaksPerMonth ?? (w.peakHoursPerDay !== undefined && w.peakDurationMin === undefined ? 30 : WORKLOAD_DEFAULTS.peaksPerMonth);
  return [
    ["Normal rate", <Num pv={f["input.rps"]} className="min-w-6" />],
    ["Read share", <Num pv={f["input.read_pct"]} className="min-w-6" />],
    ["Payload", <Num pv={f["input.payload_kb"]} className="min-w-6" />],
    ["Peak multiplier", <Num pv={f["input.peak_multiplier"]} className="min-w-6" />],
    ["Peak rate", <Num pv={f["input.peak_rate"]} className="min-w-6" />],
    ["Peak length", `${dur} min`],
    ["Peaks a month", String(peaks)],
    ["Completion window", `${w.completionWindowMin ?? WORKLOAD_DEFAULTS.completionWindowMin} min`],
    ["Peak billing", (w.peakProvisioning ?? "during_peak") === "always" ? "always" : "during peak"],
    ["Data sent out", r.transfer ? "included" : "not included"],
    ["Budget", c.budgetMonthlyUSD === null ? "none" : money(c.budgetMonthlyUSD, true)],
    ["Latency limit", c.maxLatencyMs === null ? "none" : `${c.maxLatencyMs} ms`],
    ["Utilization limit", <Num pv={f["input.target_utilisation"]} className="min-w-6" />],
  ];
}

export function ReportBody({ img }: { img: string | null }) {
  const arch = useStore((s) => s.arch);
  const r = useStore((s) => s.result);
  const report = useStore((s) => s.report);
  const prov = arch.workload.peakProvisioning ?? "during_peak";
  return (
    <div className="space-y-4 text-sm text-slate-900">
      <div>
        <h2 className="text-xl font-bold">{arch.name || "Untitled design"}</h2>
        <div className="text-xs text-slate-600">Run {r.runId} · {r.engineVersion} · {r.modelVersion} · {r.priceBookVersion} · {r.capacityModelVersion} · {r.profile} profile · {new Date().toLocaleString()}</div>
      </div>
      {img && <img src={img} alt="Design" className="w-full rounded border border-slate-200" />}

      <section>
        <h3 className="mb-1 text-base font-semibold">Verdict</h3>
        <div className="flex flex-wrap items-center gap-3">
          {arch.nodes.length > 0 && !gapOf(r) && !unfinished(r, arch) && <VerdictBadge verdict={r.verdict} size="lg" />}
          <span className="font-semibold">{!arch.nodes.length ? "Empty design: there is nothing to check yet" : unfinished(r, arch) ? "Not connected yet: no request reaches a component" : gapOf(r) ? `Incomplete: ${plainNames(gapOf(r)!.issue.message, r.nodes)}` : r.verdict === "FEASIBLE" ? "Every check passes" : r.verdict === "INFEASIBLE" ? failsText(r) : "The design has errors"}</span>
          {r.costDuringPeak.value === r.costAlways.value ? <span className="font-bold">cost <Num pv={r.monthlyCost} /></span> : <>
            <span className={prov === "during_peak" ? "font-bold" : ""}>cost, extra replicas at the peak only <Num pv={r.costDuringPeak} /></span>
            <span className={prov === "always" ? "font-bold" : ""}>cost, every replica all month <Num pv={r.costAlways} /></span>
          </>}
          <span>highest latency <Num pv={r.latency.mean} /></span>
          <span>mean service time <Num pv={r.latency.expected} /></span>
        </div>
        <p className="mt-1.5 text-xs text-slate-600">{costBasisText(costBasis(arch.profile, arch.workload.includeTransferOut), today())}</p>
        <ul className="mt-1 text-xs">
          {arch.nodes.length > 0 && r.checks.map((c) => <li key={c.id}><b>{CHECK_WORD[c.id] ?? c.id}</b>: {c.state === "NOT_APPLICABLE" ? "not applicable" : c.passed ? "passes" : "fails"}. {humanTiers(c.message)}</li>)}
        </ul>
      </section>

      <section>
        <h3 className="mb-1 text-base font-semibold">Workload</h3>
        <div className="grid grid-cols-2 gap-x-6 text-xs">
          {wl(arch, r).map(([k, v]) => <div key={k} className="flex justify-between border-b border-slate-200 py-0.5"><span className="text-slate-600">{k}</span><span>{v}</span></div>)}
        </div>
      </section>

      <section className="break-inside-avoid">
        <h3 className="mb-1 text-base font-semibold">Components</h3>
        <table className="w-full text-xs [&_td]:pr-2 [&_th]:pr-2 [&_tr]:break-inside-avoid">
          <thead className="text-left text-slate-600"><tr><th className="py-1">Component</th><th>Type</th><th>Size</th><th>Load</th><th>Utilization</th><th>Latency</th><th>Backlog</th><th>Health</th><th className="text-right">Cost</th></tr></thead>
          <tbody>
            {r.nodes.map((n) => (
              <tr key={n.nodeId} className="border-t border-slate-200 align-top">
                <td className="py-0.5 pr-1">{n.label} <span className="font-mono text-[10px] text-slate-600">{n.nodeId}</span></td>
                <td className="pr-1">{n.type}</td>
                <td className="pr-1 font-mono">{tierLabel(n.tierId)} ×{n.replicas}</td>
                <td className="pr-1"><Num pv={n.totalRps} className="min-w-6" /></td>
                <td className="pr-1">{n.utilisation ? <Num pv={n.utilisation} className="min-w-6" /> : "no limit"}</td>
                <td className="pr-1">{n.onRequestPath ? <Num pv={n.latency} className="min-w-6" /> : "off path"}</td>
                <td className="pr-1">{n.backlog ? <Num pv={n.backlog} className="min-w-6" /> : "—"}{n.drainMinutes && <> / <Num pv={n.drainMinutes} className="min-w-6" /></>}{n.lag && <> · lag <Num pv={n.lag} className="min-w-6" /></>}</td>
                <td className={`pr-1 ${healthStyle(n.health).text}`}>{healthStyle(n.health).label}</td>
                <td className="text-right"><Num pv={n.monthlyCost} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section>
        <h3 className="mb-1 text-base font-semibold">Price rows used</h3>
        <table className="w-full text-xs [&_td]:pr-2 [&_th]:pr-2 [&_tr]:break-inside-avoid">
          <thead className="text-left text-slate-600"><tr><th className="py-1">Price id</th><th>Description</th><th className="text-right">Quantity</th><th className="text-right">Unit price</th><th className="text-right">Cost</th><th className="pl-2">Source</th></tr></thead>
          <tbody>
            {r.costLines.map((l) => (
              <tr key={l.id} className="border-t border-slate-200 align-top">
                <td className="py-0.5 pr-1 font-mono">{l.priceId}</td>
                <td className="pr-1">{l.description}</td>
                <td className="pr-1 text-right tabular-nums">{numberFormat(3).format(l.quantity)} {l.quantity === 1 ? l.unit.replace(/^(instance-month|hour|month|GB-month)s$/, "$1") : l.unit}</td>
                <td className="pr-1 text-right tabular-nums">${l.unitPrice}</td>
                <td className="text-right"><Num pv={l.cost} /></td>
                <td className="pl-2 text-[10px] text-slate-600">{l.cost.source}{l.cost.sourceUrl && <> · <a className="underline" href={l.cost.sourceUrl} target="_blank" rel="noreferrer noopener">{l.cost.sourceUrl}</a></>}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-slate-300 font-semibold"><td className="py-0.5" colSpan={4}>Total ({prov === "always" ? "billed always" : "billed during peak"})</td><td className="text-right"><Num pv={r.monthlyCost} /></td><td /></tr>
          </tbody>
        </table>
      </section>

      {r.issues.length > 0 && (
        <section>
          <h3 className="mb-1 text-base font-semibold">Diagnostics</h3>
          <ul className="text-xs">{r.issues.map((i, k) => <li key={k}>[{i.severity}] {i.message}{i.fix ? ` Fix: ${i.fix}` : ""}</li>)}</ul>
        </section>
      )}

      {report && (
        <section className="break-before-page">
          <h3 className="mb-1 text-base font-semibold">Decision report</h3>
          <ReportView report={report} />
        </section>
      )}
    </div>
  );
}
