// The current design at Azure's list prices: the engine's quantities, another cloud's prices. Cost only.
import { useMemo, useState } from "react";
import { compareAzure, compareRegions } from "@systemcraft/engine";
import { plainDate } from "@systemcraft/knowledge";
import { useStore } from "../store";
import { Section } from "../components/ui";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** These tables count more than the top bar does, so the two totals are put side by side first. */
export function CloudBaseline() {
  const arch = useStore((s) => s.arch), here = useStore((s) => s.result.monthlyCost.value);
  const c = useMemo(() => compareRegions(arch), [arch]);
  if (!c || here === null || Math.abs(c.home.cost - here) < 0.01) return null;
  return (
    <p data-testid="cloud-baseline" className="mt-3 rounded-lg bg-indigo-50 px-3 py-2.5 text-[13px] leading-relaxed text-indigo-950">
      This part counts the charges a real bill has, so your design is <b className="font-semibold tabular-nums">{usd(c.home.cost)}</b> a month here, not the <b className="font-semibold tabular-nums">{usd(here)}</b> in the editor. The difference is data sent out, logs, standby replicas and use-based charges, which this design's price setting leaves out.
    </p>
  );
}

export function AzureCard({ open = false }: { open?: boolean }) {
  const arch = useStore((s) => s.arch);
  const [all, setAll] = useState(false);
  const c = useMemo(() => compareAzure(arch), [arch]);
  if (!c || !c.lines.length) return null;
  const lines = c.lines.filter((l) => l.aws > 0 || (l.azure ?? 0) > 0).sort((a, b) => b.aws - a.aws);
  const pct = c.differencePct;
  return (
    <Section title="The same design on Azure" collapsible defaultOpen={open}>
      <p className="text-sm text-slate-700">About <b className="tabular-nums">{usd(c.azure)}</b> a month on Azure, against <b className="tabular-nums">{usd(c.aws)}</b> on AWS{pct !== 0 && <> ({Math.abs(pct)}% {pct > 0 ? "more" : "less"})</>}.</p>
      <p className="mt-1 text-xs leading-relaxed text-slate-600">Both use list prices and the production profile, Azure's from {c.region}, read {c.readOn}. This compares cost only: speed, limits and discounts differ between clouds.</p>
      {c.notPriced > 0 && <p className="mt-1.5 text-xs text-amber-800">{usd(c.notPriced)} of the AWS cost has no Azure equivalent priced here. It is in neither total.</p>}
      <table className="mt-2 w-full text-xs tabular-nums">
        <thead><tr className="text-left text-slate-600"><th className="py-1 font-medium">Part of the bill</th><th className="text-right font-medium">AWS</th><th className="text-right font-medium">Azure</th></tr></thead>
        <tbody>
          {(all ? lines : lines.slice(0, 6)).map((l) => (
            <tr key={l.id} className="border-t border-slate-200/70 align-top">
              <td className="py-1 pr-2 text-slate-700">{l.description}{l.service && <div className="text-slate-600">{l.service}</div>}</td>
              <td className="py-1 text-right">{usd(l.aws)}</td>
              <td className="py-1 pl-3 text-right">{l.azure === null ? <span className="text-slate-600">not priced</span> : usd(l.azure)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {lines.length > 6 && <button type="button" className="mt-1.5 text-xs font-medium text-indigo-700 hover:underline" onClick={() => setAll(!all)}>{all ? "Show the largest only" : `Show all ${lines.length} lines`}</button>}
      {c.notes.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-slate-600">{c.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </Section>
  );
}

export function RegionsCard({ open = false }: { open?: boolean }) {
  const arch = useStore((s) => s.arch);
  const c = useMemo(() => compareRegions(arch), [arch]);
  if (!c || !arch.nodes.length) return null;
  const most = Math.max(c.home.cost, ...c.regions.map((r) => r.cost));
  const rows = [{ ...c.home, differencePct: 0, notPriced: [] as string[] }, ...c.regions].sort((a, b) => a.cost - b.cost);
  return (
    <Section title="The same design in other AWS regions" collapsible defaultOpen={open}>
      <table className="w-full text-xs tabular-nums">
        <thead><tr className="text-left text-slate-600"><th className="py-1 font-medium">Region</th><th className="text-right font-medium">Cost a month</th><th className="pl-3 text-right font-medium">Difference</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-200/70">
              <td className="py-1.5 pr-2 text-slate-800">{r.name} <span className="text-slate-600">{r.id}</span><span aria-hidden className="mt-1 block h-1 rounded-full bg-indigo-400/70" style={{ width: `${most > 0 ? (100 * r.cost) / most : 0}%` }} /></td>
              <td className="py-1.5 text-right align-top font-medium text-slate-900">{usd(r.cost)}</td>
              <td className="py-1.5 pl-3 text-right align-top text-slate-600">{r.id === c.home.id ? "this design" : `${r.differencePct > 0 ? "+" : r.differencePct < 0 ? "−" : ""}${Math.abs(r.differencePct).toFixed(1)}%`}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs leading-relaxed text-slate-600">AWS list prices read {plainDate(c.readOn)}, using the Real AWS charges profile. A cheaper region far from your users makes every request slower, and some data may not leave its country.</p>
      {c.regions.some((r) => r.notPriced.length) && <p className="mt-1 text-xs text-amber-800">Without a price in some regions, so counted as here: {[...new Set(c.regions.flatMap((r) => r.notPriced))].join(", ")}.</p>}
    </Section>
  );
}
