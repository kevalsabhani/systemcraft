import { useEffect, useId, useRef, useState } from "react";
import type { Architecture, LatencyStat, PeakProvisioning, Profile, QuotaKey } from "@systemcraft/shared";
import { LINE_ITEM_HINTS, WORKLOAD_DEFAULTS, getType, PRODUCTION, PRODUCTION_TYPES, QUOTAS, priceFor } from "@systemcraft/knowledge";
import { MAX_RPS } from "@systemcraft/engine";
import { updateArch, useStore } from "../store";
import { Num } from "../components/Num";
import { Button, Field, FieldId, NumInput, Select, Toggle, Badge } from "../components/ui";
import { Help, type HelpTopic } from "../help";
import { GLASS, Segmented } from "../components/kit";
import { Icon } from "../components/Icon";
import { numberFormat, utilizationLimit } from "../format";

type W = Architecture["workload"];
type C = Architecture["constraints"];

function Item({ label, help, children }: { label: string; help?: HelpTopic; children: React.ReactNode }) {
  const id = useId();
  return (
    <div>
      <div className="mb-0.5 flex min-h-6 items-center text-xs font-medium text-slate-600"><label htmlFor={id}>{label}</label>{help && <Help topic={help} />}</div>
      <FieldId.Provider value={id}>{children}</FieldId.Provider>
    </div>
  );
}

/** Legacy peakHoursPerDay maps to 30 peaks a month of that length (the engine's own mapping); editing either field makes it explicit. */
function peakFields(w: W): { dur: number; peaks: number } {
  if (w.peakHoursPerDay !== undefined && w.peakDurationMin === undefined && w.peaksPerMonth === undefined) return { dur: w.peakHoursPerDay * 60, peaks: 30 };
  return { dur: w.peakDurationMin ?? WORKLOAD_DEFAULTS.peakDurationMin, peaks: w.peaksPerMonth ?? WORKLOAD_DEFAULTS.peaksPerMonth };
}

/** A labelled number field for the workload popover. */
function Fig({ id, label, unit, prefix, help, children }: { id: string; label: string; unit?: string; prefix?: string; help?: HelpTopic; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 transition focus-within:border-indigo-300 focus-within:ring-2 focus-within:ring-indigo-200/60">
      <span className="flex min-h-6 items-center text-xs text-slate-600"><label htmlFor={id} className="flex-1">{label}</label>{help && <Help topic={help} />}</span>
      <label htmlFor={id} className="flex items-baseline gap-1">
        {prefix && <span className="text-sm text-slate-600">{prefix}</span>}
        <FieldId.Provider value={id}>{children}</FieldId.Provider>
        {unit && <span className="text-xs text-slate-600">{unit}</span>}
      </label>
    </div>
  );
}

const fmtN = (v: number) => numberFormat(2).format(v);

/** The workload as one short summary in the top bar; a click opens every setting. */
export function WorkloadChip() {
  // during a scenario the figures beside this are for the scenario's traffic, so show that traffic
  const w = useStore((s) => s.overlay?.arch?.workload ?? s.arch.workload);
  const scenario = useStore((s) => !!s.overlay?.arch);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="relative" ref={ref} data-tour="workload">
      <button
        className={`inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-left transition ${open ? "bg-slate-900/90 text-white" : "border border-slate-300 bg-white text-slate-800 hover:border-slate-400"}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="Traffic, budget and latency limit"
      >
        <Icon name="sliders" size={15} />
        <span className="flex flex-col leading-tight">
          <span className={`text-[10px] ${open ? "text-slate-300" : "text-slate-600"}`}>{scenario ? "Traffic in this scenario" : "Traffic"}</span>
          <span className="whitespace-nowrap text-xs font-medium tabular-nums">{fmtN(w.rps)} requests/s{(w.peakMultiplier ?? 1) > 1 ? `, ${fmtN(w.peakMultiplier!)}× at peak` : ""}</span>
        </span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className={`shrink-0 ${open ? "rotate-180 text-slate-300" : "text-slate-600"}`}><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && <WorkloadPopover onClose={() => setOpen(false)} />}
    </div>
  );
}

function WorkloadPopover({ onClose }: { onClose: () => void }) {
  const arch = useStore((s) => s.arch);
  const [tab, setTab] = useState<"traffic" | "peaks" | "model" | "lineitems">("traffic");
  const w = arch.workload;
  const c = arch.constraints;
  const setW = (fn: (w: W) => void) => updateArch((a) => fn(a.workload));
  const setC = (fn: (c: C) => void) => updateArch((a) => fn(a.constraints));
  const setPeak = (k: "dur" | "peaks", v: number) => setW((x) => {
    const cur = peakFields(x);
    x.peakDurationMin = k === "dur" ? v : cur.dur;
    x.peaksPerMonth = k === "peaks" ? v : cur.peaks;
    delete x.peakHoursPerDay;
  });
  const pk = peakFields(w);
  const target = utilizationLimit(arch);
  const quotas = arch.profile === "production" ? quotasUsed(arch) : [];
  const n = (arch.lineItems ?? []).length;
  return (
    <div className={`sc-pop absolute left-0 top-full z-50 mt-3 max-h-[calc(100dvh-var(--sc-top,0px)-var(--sc-header-h,56px)-2.5rem)] w-[min(480px,calc(100vw-2rem))] overflow-y-auto rounded-2xl max-lg:fixed max-lg:inset-x-3 max-lg:top-[calc(var(--sc-top,0px)+var(--sc-header-h,56px)+0.75rem)] max-lg:mx-auto max-lg:mt-1 ${GLASS}`}>
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2.5">
        <Segmented size="xs" value={tab} onChange={setTab} options={[
          { value: "traffic", label: "Traffic and limits" }, { value: "peaks", label: "Peaks" }, { value: "model", label: "Model" }, { value: "lineitems", label: `Other costs${n ? ` (${n})` : ""}` },
        ]} />
        <button className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100" onClick={onClose} aria-label="Close"><Icon name="close" size={15} /></button>
      </div>
      {tab === "traffic" && (
        <div className="space-y-4 p-4">
          <div>
            <div className="mb-2 text-xs font-semibold text-slate-900">Traffic</div>
            <div className="grid grid-cols-2 gap-2">
              <Fig id="w-rps" label="Normal rate" unit="req/s"><NumInput bare label="Normal rate in requests per second" value={w.rps} min={0} max={MAX_RPS} onChange={(v) => v !== undefined && setW((x) => { x.rps = v; })} className="w-full" /></Fig>
              <Fig id="w-read" label="Reads" unit="%"><NumInput bare label="Read share in percent" value={Math.round(w.readRatio * 10000) / 100} min={0} max={100} onChange={(v) => v !== undefined && setW((x) => { x.readRatio = Math.round(v * 100) / 10000; })} className="w-full" /></Fig>
              <Fig id="w-peak" label="Peak (× normal)" unit="×" help="peak"><NumInput bare label="Peak multiplier" value={w.peakMultiplier ?? 1} min={1} max={100} step={0.5} onChange={(v) => v !== undefined && setW((x) => { x.peakMultiplier = v; })} className="w-full" /></Fig>
              <Fig id="w-kb" label="Payload" help="payload" unit="KB"><NumInput bare label="Payload in KB" value={w.avgPayloadKB} min={0} max={100_000} onChange={(v) => v !== undefined && setW((x) => { x.avgPayloadKB = v; })} className="w-full" /></Fig>
            </div>
          </div>
          <div>
            <div className="mb-2 text-xs font-semibold text-slate-900">Limits <span className="font-normal text-slate-600">(leave empty for none)</span></div>
            <div className="grid grid-cols-2 gap-2">
              <Fig id="w-budget" label="Monthly budget" prefix="$"><NumInput bare label="Monthly budget in dollars" value={c.budgetMonthlyUSD ?? undefined} min={0} allowEmpty placeholder="none" onChange={(v) => setC((x) => { x.budgetMonthlyUSD = v ?? null; })} className="w-full" /></Fig>
              <Fig id="w-lat" label="Latency" prefix="≤" unit="ms"><NumInput bare label="Latency limit in ms" value={c.maxLatencyMs ?? undefined} min={0.01} allowEmpty placeholder="none" onChange={(v) => setC((x) => { x.maxLatencyMs = v ?? null; })} className="w-full" /></Fig>
              {c.maxLatencyMs != null && (
                <div className="col-span-2">
                  <Item label="The latency limit applies to" help="latencyStat">
                    <Select<LatencyStat> className="w-full" value={c.latencyStat ?? "mean"} onChange={(v) => setC((x) => { x.latencyStat = v === "mean" ? undefined : v; })}
                      options={[{ value: "mean", label: "The mean request" }, { value: "p95", label: "95 of 100 requests (p95)" }, { value: "p99", label: "99 of 100 requests (p99)" }]} />
                  </Item>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {tab === "peaks" && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 p-4">
          <Item label="Peak length (min)" help="peakLength"><NumInput value={pk.dur} min={1} max={1440} onChange={(v) => v !== undefined && setPeak("dur", v)} className="w-full" /></Item>
          <Item label="Peaks per month"><NumInput value={pk.peaks} min={0} max={1000} step={1} onChange={(v) => v !== undefined && setPeak("peaks", v)} className="w-full" /></Item>
          <Item label="Backlog must clear within (min)" help="completionWindow">
            <NumInput value={w.completionWindowMin ?? WORKLOAD_DEFAULTS.completionWindowMin} min={1} max={100_000} onChange={(v) => v !== undefined && setW((x) => { x.completionWindowMin = v; })} className="w-full" />
          </Item>
          <Item label="Billing of peak capacity" help="peakBilling">
            <Select<PeakProvisioning>
              value={w.peakProvisioning ?? "during_peak"}
              onChange={(v) => setW((x) => { x.peakProvisioning = v; })}
              options={[{ value: "during_peak", label: "Only during peaks" }, { value: "always", label: "All month" }]}
              className="w-full"
            />
          </Item>
          <Item label="Utilization limit" help="utilizationLimit">
            <Select<string>
              value={target === 0.7 ? "0.7" : target === 0.95 ? "0.95" : String(target)}
              onChange={(v) => setC((x) => { x.maxUtilisation = Number(v); })}
              options={[{ value: "0.95", label: "95%" }, { value: "0.7", label: "70%" }, ...(target !== 0.7 && target !== 0.95 ? [{ value: String(target), label: `${target * 100}% (imported)` }] : [])]}
              className="w-full"
            />
          </Item>
          <div className="flex items-end pb-1.5"><Toggle label="Include data sent out" checked={w.includeTransferOut ?? arch.profile === "production"} onChange={(v) => setW((x) => { x.includeTransferOut = v === (arch.profile === "production") ? undefined : v; })} help="transferOut" /></div>
        </div>
      )}
      {tab === "model" && (
        <div className="space-y-3 p-4">
          <Item label="Cost model" help="costModel">
            <Select<Profile>
              value={arch.profile}
              onChange={(v) => updateArch((a) => { a.profile = v; })}
              options={[{ value: "production", label: "Real AWS charges (recommended)" }, { value: "standard", label: "Price chart only" }, { value: "advanced", label: "Price chart with extra assumptions" }]}
              className="w-full"
            />
          </Item>
          {arch.profile === "production" && (
            <>
              <p className="text-xs leading-relaxed text-slate-600">Adds data sent out, load-balancer use, logs, traffic between zones, standby replicas and CPU credits, at AWS list prices. Checks AWS quotas, connection and network limits, and keeps utilization below 70% unless you set another target.</p>
              <Item label="Logs per request and service (KB)" help="logs">
                <NumInput value={w.logKbPerRequest ?? PRODUCTION.logKbPerRequest.value} min={0} max={1000} step={0.1} onChange={(v) => v !== undefined && setW((x) => { x.logKbPerRequest = v; })} className="w-full" />
              </Item>
              {quotas.map((k) => (
                <Item key={k} help="quota" label={`Your AWS quota: ${QUOTAS[k].label.replace(/^[A-Z](?=[a-z])/, (x) => x.toLowerCase())}`}>
                  <NumInput value={arch.quotas?.[k]} min={1} step={1000} allowEmpty placeholder={`default ${QUOTAS[k].limit.toLocaleString("en-US")}`} className="w-full"
                    onChange={(v) => updateArch((a) => { const q = { ...a.quotas }; if (v === undefined) delete q[k]; else q[k] = v; if (Object.keys(q).length) a.quotas = q; else delete a.quotas; })} />
                </Item>
              ))}
            </>
          )}
          <div className="flex flex-col gap-2">
            <Toggle help="multiTenant" label="Multi-tenant" checked={!!arch.multiTenant} onChange={(v) => updateArch((a) => { a.multiTenant = v || undefined; })} />
            <Toggle help="n1" label="Survive losing one replica (N+1)" checked={!!c.requireN1} onChange={(v) => setC((x) => { x.requireN1 = v || undefined; })} />
          </div>
        </div>
      )}
      {tab === "lineitems" && <LineItems />}
    </div>
  );
}

/** The account quotas this design's parts count against. */
function quotasUsed(arch: Architecture): QuotaKey[] {
  const kinds = new Set(arch.nodes.map((n) => PRODUCTION_TYPES[getType(n.type)?.id ?? ""]?.quota));
  return (Object.keys(QUOTAS) as QuotaKey[]).filter((k) => kinds.has(k as never) || (kinds.has("table_units") && k.startsWith("table_")));
}

const NO_ITEMS: NonNullable<Architecture["lineItems"]> = [];

function LineItems() {
  const items = useStore((s) => s.arch.lineItems) ?? NO_ITEMS;
  const costLines = useStore((s) => s.result.costLines);
  const profile = useStore((s) => s.arch.profile);
  const [pick, setPick] = useState(Object.keys(LINE_ITEM_HINTS)[0]);
  const ids = [...new Set([...Object.keys(LINE_ITEM_HINTS), ...items.map((i) => i.priceId)])];
  const setItem = (i: number, fn: (x: NonNullable<Architecture["lineItems"]>[number]) => void) =>
    updateArch((a) => { const li = a.lineItems ?? []; if (li[i]) fn(li[i]); a.lineItems = li; });
  return (
    <div className="max-h-80 overflow-y-auto px-4 py-3">
      <div className="mb-1 text-[11px] text-slate-600">Costs that do not depend on requests, such as storage, DNS or a firewall.</div>
      <table className="w-full text-xs">
        <thead className="text-left text-slate-600">
          <tr><th className="py-1">Price row</th><th>Quantity</th><th>Unit price</th><th>Note</th><th className="text-right">Line cost</th><th /></tr>
        </thead>
        <tbody>
          {items.map((it, i) => {
            const p = priceFor(it.priceId, profile);
            const line = costLines.find((l) => l.id === `lineitem.${i}`);
            return (
              <tr key={i} className="border-t border-slate-200">
                <td className="py-1 pr-2">
                  <Select value={it.priceId} onChange={(v) => setItem(i, (x) => { x.priceId = v; })} options={ids.map((id) => ({ value: id, label: id }))} />
                  <div className="text-[10px] text-slate-600">{LINE_ITEM_HINTS[it.priceId] ?? p?.component ?? "unknown price row"}</div>
                </td>
                <td className="pr-2"><NumInput value={it.quantity} min={0} onChange={(v) => v !== undefined && setItem(i, (x) => { x.quantity = v; })} /></td>
                <td className="pr-2 text-slate-600">{p ? `$${p.price} / ${p.per}` : <Badge tone="red">not in price book</Badge>}</td>
                <td className="pr-2"><input className="w-40 rounded border border-slate-300 px-1.5 py-0.5" value={it.note ?? ""} onChange={(e) => setItem(i, (x) => { x.note = e.target.value || undefined; })} /></td>
                <td className="text-right tabular-nums"><Num pv={line?.cost} /></td>
                <td className="pl-2 text-right"><Button size="xs" variant="ghost" onClick={() => updateArch((a) => { a.lineItems = (a.lineItems ?? []).filter((_, k) => k !== i); })}>✕</Button></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-2">
        <Field label="Add line item">
          <div className="flex items-center gap-2">
            <Select value={pick} onChange={setPick} options={Object.entries(LINE_ITEM_HINTS).map(([id, d]) => ({ value: id, label: `${id} — ${d}` }))} />
            <Button size="xs" onClick={() => updateArch((a) => { a.lineItems = [...(a.lineItems ?? []), { priceId: pick, quantity: 1 }]; })}>Add</Button>
          </div>
        </Field>
      </div>
    </div>
  );
}
