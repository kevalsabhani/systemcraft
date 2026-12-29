// <Num pv={…}/>: every engine number is clickable and opens its derivation (figure id, value, formula, inputs, source).
import type { PValue } from "@systemcraft/shared";
import { priceRowUrl } from "@systemcraft/knowledge";
import { fmtPv, type NumFormat } from "../format";
import { getState, showWhy, useStore } from "../store";
import { Badge, Modal } from "./ui";
import { Disclosure } from "./kit";
import { numberFormat } from "../format";

export function Num({ pv, format = "auto", unit = true, className = "", fallback = "—" }: {
  pv: PValue | null | undefined; format?: NumFormat; unit?: boolean; className?: string; fallback?: string;
}) {
  if (!pv) return <span className={`text-slate-600 ${className}`}>{fallback}</span>;
  const off = pv.state && pv.state !== "OK";
  const tone = pv.state === "SATURATED" || pv.state === "NEVER_DRAINS" ? "font-semibold text-red-700" : off ? "text-slate-600" : "";
  return (
    <button
      type="button"
      className={`nodrag nopan -my-1 inline-flex min-h-6 cursor-help items-center rounded-sm tabular-nums decoration-dotted underline-offset-[3px] hover:bg-indigo-50 hover:text-indigo-700 hover:underline hover:decoration-indigo-400 ${tone} ${className}`}
      title="See how this was calculated"
      onClick={(e) => { e.stopPropagation(); showWhy(pv); }}
    >
      {fmtPv(pv, format, unit)}
      {pv.approximate && <sup className="ml-0.5 text-[9px] text-amber-700" aria-label="approximate">≈</sup>}
    </button>
  );
}

/** Open the derivation of a figure of the current run by figure id (used by AI tokens). */
export function showFigure(id: string, fallback?: PValue) {
  const f = getState().result.figures[id];
  showWhy(f ?? fallback ?? null);
}

/** How full a part is, as a sum a reader can check: the requests it gets over what it can take. */
function InWords({ pv }: { pv: PValue }) {
  const i = pv.inputs ?? {}, n = (k: string) => (typeof i[k] === "number" ? (i[k] as number) : null);
  const reads = n("load.read"), writes = n("load.write"), capR = n("capR"), capW = n("capW");
  if (reads === null || writes === null || !capR || !capW) return null;
  const f = (v: number) => numberFormat(2).format(v);
  const sum = capR === capW ? `${f(reads + writes)} requests per second at peak ÷ ${f(capR)} it can take`
    : [reads > 0 && `${f(reads)} reads per second ÷ ${f(capR)} it can take`, writes > 0 && `${f(writes)} writes per second ÷ ${f(capW)} it can take`].filter(Boolean).join(" + ");
  return <p data-testid="in-words" className="rounded-lg bg-indigo-50 px-3 py-2 text-[13px] text-indigo-950">{sum || "No requests reach it"} = <b className="font-semibold">{fmtPv(pv)}</b></p>;
}

/** The engine's names for what goes into a figure, in words. */
const INPUT: Record<string, string> = {
  "load.read": "Reads per second at peak", "load.write": "Writes per second at peak", capR: "Reads per second of capacity", capW: "Writes per second of capacity", load: "Requests per second at peak",
  "load.read.sync": "Reads per second that wait for an answer", "load.write.sync": "Writes per second that wait for an answer", "load.read.buffered": "Reads per second that come from a queue", "load.write.buffered": "Writes per second that come from a queue",
  C: "Capacity of one replica, requests per second", Cr: "Reads per second an extra replica adds", n: "Replicas", instances: "Replicas, $ per month", B: "Time with no other request waiting, in ms", u: "Utilization, from 0 to 1",
  utilisation: "Utilization, in %", "utilisation.sync": "Utilization from direct calls, in %", un: "Utilization at normal traffic, in %", rps: "Requests per second", peak: "Requests per second at peak", m: "Peak, times normal traffic", peakMultiplier: "Peak, times normal traffic",
  Hn: "Hours per month at normal traffic", Hp: "Hours per month at the peak", Hpd: "Hours per day at the peak", T: "Seconds a peak lasts", excess: "Load above what it can take, as a share", price: "Price of one unit, in $", quantity: "Units billed", normalReplicas: "Replicas kept between peaks", replicas: "Replicas",
  storageGb: "Stored data, in GB", storage: "Storage, $ per month", standby: "Standby replica, $ per month", standby_storage: "Standby storage, $ per month", cpu_credits: "Extra CPU, $ per month", hours: "Hours, $ per month", capacity_units: "Capacity units, $ per month", logs: "Logs, $ per month", reads: "Reads, $ per month", writes: "Writes, $ per month", data_out: "Data sent out, $ per month",
  requests: "Requests per month", logKb: "KB logged for each request", budget: "Budget, $ per month", total: "Total, $ per month", node: "Component", vcpu: "Virtual CPUs", baseline: "CPU share included", normal: "At normal traffic", r: "Reads, in % of requests", payloadKb: "KB in each request", payload: "KB in each request", share: "Share that crosses zones", unitsPerRequest: "Billing units for each request", limit: "The limit",
};
/** The names a formula cannot be read with; single letters stay, and the list below the formula says what each is. */
const SPELLED = Object.keys(INPUT).filter((k) => /[.A-Z]/.test(k) && k.length > 2).sort((a, b) => b.length - a.length);
const spell = (formula: string) => formula.replace(new RegExp(`(?<![\\w.])(?:${SPELLED.map((k) => k.replace(/\./g, "\\.")).join("|")})(?![\\w.])`, "g"), (k, at: number) => { const w = INPUT[k].replace(/, (?:in|\$|as|times).*$/, ""); return at === 0 ? w : w[0].toLowerCase() + w.slice(1); });

export function WhyModal() {
  const pv = useStore((s) => s.why);
  const run = useStore((s) => (s.overlay && s.overlay.result.runId === s.why?.runId ? s.overlay.result : s.result));
  const node = pv?.id ? /^node\.([^.]+)\.cost$/.exec(pv.id)?.[1] : undefined;
  const rows = pv && run.runId === pv.runId ? run.costLines.filter((l) => (node ? l.nodeId === node : /^total\.cost(\.during_peak|\.always)?$/.test(pv.id ?? ""))) : [];
  const close = () => showWhy(null);
  return (
    <Modal open={!!pv} onClose={close} title="How this was calculated" wide>
      {pv && (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-baseline gap-3">
            <span className="text-2xl font-semibold tabular-nums text-slate-900">{fmtPv(pv)}</span>
            {pv.approximate ? <Badge tone="amber">approximate</Badge> : <Badge tone="green">exact under the model</Badge>}
            {pv.nodeId && <Badge tone="blue">{run.nodes.find((n) => n.nodeId === pv.nodeId)?.label ?? pv.nodeId}</Badge>}
          </div>
          <InWords pv={pv} />
          <div>
            <div className="text-xs font-semibold text-slate-600">Formula</div>
            <pre className="mt-1 whitespace-pre-wrap break-words rounded bg-slate-50 p-2 font-mono text-xs text-slate-800">{pv.formula ? spell(pv.formula) : "(none recorded)"}</pre>
          </div>
          <div>
            <div className="text-xs font-semibold text-slate-600">Inputs</div>
            {Object.keys(pv.inputs ?? {}).length === 0 ? (
              <div className="text-slate-600">No inputs recorded.</div>
            ) : (
              <table className="mt-1 w-full text-xs">
                <tbody>
                  {Object.entries(pv.inputs).map(([k, v]) => (
                    <tr key={k} className="border-b border-slate-200">
                      <td className="py-1 pr-3 text-slate-600">{run.nodes.find((x) => x.nodeId === k.replace(/^node\.([^.]+)\..*$/, "$1"))?.label ?? INPUT[k] ?? k.replace(/[._]/g, " ")}{INPUT[k] && !SPELLED.includes(k) && new RegExp(`(?<![\\w.])${k}(?![\\w.])`).test(pv.formula ?? "") && <span className="ml-1 font-mono text-slate-600">({k})</span>}</td>
                      <td className="py-1 text-right font-mono tabular-nums text-slate-900">{typeof v === "number" ? run.nodes.some((x) => x.nodeId === k) ? fmtPv({ ...pv, value: v, state: "OK" }) : numberFormat(6).format(v) : v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {rows.length > 0 && (
            <div>
              <div className="text-xs font-semibold uppercase text-slate-600">Price × quantity, from the price chart</div>
              <table className="mt-1 w-full text-xs">
                <tbody>
                  {rows.map((l) => (
                    <tr key={l.id} className="border-b border-slate-100 align-top">
                      <td className="py-1 pr-3 text-slate-700">{l.description}<span className="block text-[11px] text-slate-600">{numberFormat(3).format(l.quantity)} {l.quantity === 1 ? l.unit.replace(/^(instance-month|hour|month|GB-month)s$/, "$1") : l.unit} × ${l.unitPrice} · chart row {priceRowUrl(l.priceId) ? <a className="text-indigo-700 underline" href={priceRowUrl(l.priceId)} target="_blank" rel="noreferrer noopener">{l.priceId} ↗</a> : l.priceId}</span></td>
                      <td className="py-1 text-right tabular-nums text-slate-900">{fmtPv(l.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div>
            <div className="text-xs font-semibold uppercase text-slate-600">Source / chart row</div>
            <div className="mt-1 text-slate-800">{/^F-[A-Z]+-\d+/.test(pv.source ?? "") ? "Calculated by SystemCraft from the figures above" : pv.source || "(none recorded)"}</div>
            {pv.sourceUrl && (
              <a href={pv.sourceUrl} target="_blank" rel="noreferrer noopener" className="text-xs text-blue-700 underline">{pv.sourceUrl}</a>
            )}
          </div>
          {pv.flags && pv.flags.length > 0 && (
            <div className="flex flex-wrap gap-1">{pv.flags.map((f) => <Badge key={f} tone="amber">{f}</Badge>)}</div>
          )}
          <Disclosure label="Names used in the export">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-slate-600 [&_dd]:break-all [&_dd]:font-mono [&_dd]:text-slate-800">
              <dt>Figure</dt><dd>{pv.id ?? "(not a stored figure)"}</dd>
              <dt>Exact value</dt><dd>{pv.value === null ? pv.state ?? "none" : String(pv.value)} {pv.unit}</dd>
              {pv.formulaId && <><dt>Formula</dt><dd>{pv.formulaId}: {pv.formula}</dd></>}
              <dt>Run</dt><dd>{pv.runId}</dd>
            </dl>
          </Disclosure>
        </div>
      )}
    </Modal>
  );
}
