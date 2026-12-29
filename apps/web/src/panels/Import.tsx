// Importing infrastructure code, and calibrating the design from a running system's metrics. The parsing is loaded on
// first use, as most visits need neither. Files are read in the browser and never sent to the server.
import { useState } from "react";
import type { Calibration, Comparison } from "@systemcraft/integrations";
import { decodeText } from "@systemcraft/integrations/text";
import { errorText } from "../api";
import { applyDesign, getState, go, loadOwn, setObserved, setState, toast, useStore } from "../store";
import { Badge, Button, ErrorNote, Modal, Spinner } from "../components/ui";

const tools = () => import("@systemcraft/integrations");
export const readText = async (f: File) => decodeText(new Uint8Array(await f.arrayBuffer()));

/** A Terraform plan or state, or a Compose file, rather than a SystemCraft design. */
export function looksLikeCode(name: string, text: string): boolean {
  return /\.ya?ml$/i.test(name) || /"(systemcraftExport|planned_values|terraform_version|root_module)"\s*:/.test(text.slice(0, 200_000));
}

export async function importCode(name: string, text: string): Promise<void> {
  const t = await tools();
  const r = /\.ya?ml$/i.test(name) ? t.importCompose(text) : t.isAwsExport(text) ? t.importAws(text) : t.importTerraform(text);
  r.architecture.id = `import-${Date.now().toString(36)}`;
  loadOwn(r.architecture);
  go("editor");
  if (r.observed) setObserved(name, r.observed);
  setState({ imported: { from: name, notes: r.notes }, ...(r.observed ? { tab: "advise" as const, improve: "review" as const, panelOpen: true } : {}) });
}

export async function importMetrics(name: string, text: string): Promise<void> {
  const t = await tools();
  setObserved(name, t.observedFrom(getState().arch, t.parseMetrics(text)));
}

export function ImportNotes() {
  const imported = useStore((s) => s.imported), arch = useStore((s) => s.arch);
  if (!imported) return null;
  const list = (level: string) => imported.notes.filter((n) => n.level === level);
  return (
    <Modal open onClose={() => setState({ imported: null })} title={`Imported ${imported.from}`} wide>
      <p className="text-sm text-slate-700">{arch.nodes.length} components and {arch.edges.length} connections are on the canvas. Check what the file could not say:</p>
      {([["assumed", "Assumed, for you to check", "amber"], ["ignored", "Left out", "slate"], ["found", "Added to the cost", "slate"]] as const).map(([level, title, tone]) => list(level).length > 0 && (
        <section key={level} className="mt-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">{title} <Badge tone={tone}>{list(level).length}</Badge></h3>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm text-slate-700">{list(level).map((n) => <li key={n.text} className="break-words">{n.text}</li>)}</ul>
        </section>
      ))}
      <div className="mt-5"><Button variant="primary" onClick={() => setState({ imported: null })}>View the design</Button></div>
    </Modal>
  );
}

const NAMES: Record<Comparison["metric"], [string, string]> = { rps: ["Requests", " req/s"], cpu: ["CPU", "%"], latency: ["Latency", " ms"] };
const n1 = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 1 });

export function CalibrateWindow() {
  const open = useStore((s) => s.calibrating), arch = useStore((s) => s.arch);
  const [out, setOut] = useState<(Calibration & { typical: [number | null, number | null] }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => { setState({ calibrating: false }); setOut(null); setError(null); };
  const read = async (f: File) => {
    setBusy(true); setError(null); setOut(null);
    try { const t = await tools(); const c = t.calibrate(getState().arch, t.parseMetrics(await readText(f))); setOut({ ...c, typical: [t.typicalError(c.before), t.typicalError(c.after)] }); }
    catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const label = (id: string) => arch.nodes.find((n) => n.id === id)?.label ?? id;
  const usable = out?.parts.some((p) => p.capacityRps !== null || p.p95 !== null || p.p99 !== null);
  return (
    <Modal open={open} onClose={close} title="Calibrate from metrics" wide>
      <p className="text-sm text-slate-700">Uses the request rate and CPU of your running system to calculate the real capacity of each component. The file stays in your browser.</p>
      <details className="mt-2 text-sm text-slate-700"><summary className="cursor-pointer font-medium">Which files work</summary>
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          <li>CSV with the columns <code>time,node,metric,value</code></li>
          <li>The output of <code>aws cloudwatch get-metric-data</code>, with each query labelled <code>node.metric</code></li>
          <li>A Prometheus range query whose series have the labels <code>node</code> and <code>metric</code></li>
        </ul>
        <p className="mt-1.5">Metrics: <code>rps</code> or <code>rpm</code> for all replicas together, <code>cpu</code> in percent, <code>latency</code> in ms, and <code>p95</code> and <code>p99</code> in ms if you have them. The components of this design are {arch.nodes.map((n, i) => <span key={n.id}>{i > 0 && ", "}<code>{n.id}</code> ({n.label ?? n.type})</span>)}.</p>
      </details>
      <label className="mt-4 inline-flex cursor-pointer items-center rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-medium text-slate-700 focus-within:ring-2 focus-within:ring-indigo-300 hover:bg-slate-50">
        Choose a metrics file<input type="file" className="sr-only" accept=".csv,.json,text/csv,application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void read(f); e.target.value = ""; }} />
      </label>
      {busy && <span className="ml-3"><Spinner label="Reading" /></span>}
      {error && <div className="mt-3"><ErrorNote>{error}</ErrorNote></div>}
      {out && (
        <>
          <ul className="mt-4 divide-y divide-slate-200/70 text-sm">
            {out.parts.map((p) => (
              <li key={p.node} className="py-2"><b className="font-medium text-slate-900">{label(p.node)}</b>: {p.capacityRps !== null ? <>one replica serves <b className="tabular-nums">{n1(p.capacityRps)} req/s</b> at 100% CPU</> : "not changed"}{p.kneePct !== null && `. Its latency doubles above ${p.kneePct}% CPU`}{p.note && `. ${p.note[0].toUpperCase()}${p.note.slice(1)}`}.</li>
            ))}
          </ul>
          {out.after.length > 0 && (
            <div className="mt-4">
              <p className="text-sm text-slate-700">On the last 30% of the period, which was kept out of the fit, the typical error went from <b className="tabular-nums">{n1(out.typical[0] ?? 0)}%</b> to <b className="tabular-nums">{n1(out.typical[1] ?? 0)}%</b>.</p>
              <table className="mt-2 w-full text-sm tabular-nums"><thead><tr className="text-left text-xs text-slate-600"><th className="py-1 font-medium">Component</th><th className="font-medium">Metric</th><th className="text-right font-medium">Predicted</th><th className="text-right font-medium">Measured</th><th className="text-right font-medium">Error</th></tr></thead>
                <tbody>{out.after.map((c) => <tr key={c.node + c.metric} className="border-t border-slate-200/70"><td className="py-1">{label(c.node)}</td><td>{NAMES[c.metric][0]}</td><td className="text-right">{n1(c.predicted)}{NAMES[c.metric][1]}</td><td className="text-right">{n1(c.observed)}{NAMES[c.metric][1]}</td><td className="text-right">{c.errorPct > 0 ? "+" : ""}{n1(c.errorPct)}%</td></tr>)}</tbody></table>
            </div>
          )}
          <div className="mt-5"><Button variant="primary" disabled={!usable} onClick={() => { applyDesign(out.architecture); toast("The design now uses your measured capacities, in the production profile."); close(); }}>Use these capacities</Button></div>
        </>
      )}
    </Modal>
  );
}
