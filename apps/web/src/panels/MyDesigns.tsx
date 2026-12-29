// My designs: the designs in this browser, the examples, and the backup of all of them.
import { useMemo } from "react";
import { EXAMPLES } from "@systemcraft/engine";
import type { Architecture } from "@systemcraft/shared";
import { deleteDesign, downloadBackup, duplicateDesign, go, keepLasting, lastBackup, loadArch, needsBackup, openDesign, safeRun, setState, toast, useStore } from "../store";
import type { MyDesign } from "../library";
import { FilePicker } from "../files";
import { gapOf, money, unfinished } from "../format";
import { Button, VerdictBadge } from "../components/ui";
import { CARD, Choice, CHOICE, PageFrame } from "../components/PageFrame";

/** "today", "yesterday", "on 12 Dec 2026" */
export function dayOf(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const midnight = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(d)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
}

function Figures({ arch }: { arch: Architecture }) {
  const r = useMemo(() => safeRun(arch, { skipReliability: true, skipDigest: true }), [arch]);
  const open = !arch.nodes.length ? "Empty" : r.verdict !== "INVALID" && unfinished(r, arch) ? "Not connected yet" : r.verdict !== "INVALID" && gapOf(r) ? "Incomplete" : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {open ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">{open}</span> : <VerdictBadge verdict={r.verdict} />}
      {arch.nodes.length > 0 && r.monthlyCost.value !== null && <span className="tabular-nums"><b className="font-semibold">{money(r.monthlyCost.value)}</b> a month</span>}
    </div>
  );
}

function DesignCard({ d, open }: { d: MyDesign; open: boolean }) {
  const name = d.arch.name || "Untitled design";
  const show = () => { openDesign(d.id); go("editor"); };
  const compare = () => { setState({ compareRefs: ["current", ...(open ? [] : [`design:${d.id}`])] }); go("compare"); };
  const remove = () => { const back = deleteDesign(d.id); toast(`Deleted ${name}.`, "info", [{ label: "Undo", run: () => { back(); setState({ toast: null }); } }]); };
  return (
    <li className={`flex flex-col gap-3 p-4 ${CARD} ${open ? "border-indigo-300" : ""}`}>
      <div>
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 break-words text-[15px] font-semibold">{name}</h3>
          {open && <span className="mt-0.5 shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">Open now</span>}
        </div>
        <p className="mt-0.5 text-[13px] text-slate-600">{d.arch.nodes.length} component{d.arch.nodes.length === 1 ? "" : "s"}, changed {dayOf(d.at)}{d.team ? ", from your team" : ""}</p>
      </div>
      <Figures arch={d.arch} />
      <div className="mt-auto flex flex-wrap items-center gap-1">
        <Button size="xs" variant="primary" onClick={show} aria-label={`Open ${name}`}>Open</Button>
        <Button size="xs" variant="ghost" onClick={compare} aria-label={`Compare ${name}`}>Compare</Button>
        <Button size="xs" variant="ghost" onClick={() => duplicateDesign(d.id)} aria-label={`Duplicate ${name}`}>Duplicate</Button>
        <Button size="xs" variant="ghost" onClick={remove} aria-label={`Delete ${name}`}>Delete</Button>
      </div>
    </li>
  );
}

function Backup() {
  const due = useStore(needsBackup), any = useStore((s) => s.designs.length + s.snapshots.length > 0);
  // the date is read again when the designs change, and after a download
  const at = lastBackup();
  const download = () => { downloadBackup(); toast("Downloaded all designs in one file."); };
  return (
    <section aria-label="Backup" className={`flex flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl px-4 py-3.5 text-sm ${any && due ? "bg-amber-50 text-amber-950" : "border border-slate-200 bg-white text-slate-700"}`}>
      <p className="min-w-0 flex-1 basis-80 leading-relaxed"><b className="font-semibold">Your designs are stored only in this browser.</b> Clearing its data deletes them. {any && (due ? (at ? `There are changes since your last backup, ${dayOf(at.toISOString())}.` : "You have no backup yet.") : at && `Last backup: ${dayOf(at.toISOString())}.`)}</p>
      <div className="flex gap-2">
        <Button size="sm" onClick={download}>Download all</Button>
        <FilePicker render={(choose) => <Button size="sm" onClick={() => { keepLasting(); choose(); }}>Restore</Button>} />
      </div>
    </section>
  );
}

export function MyDesignsPage() {
  const designs = useStore((s) => s.designs), mine = useStore((s) => s.mine), unread = useStore((s) => s.unreadDesigns), me = useStore((s) => s.me);
  const example = (x: (typeof EXAMPLES)[number]) => { loadArch(x.build(), { fit: true }); go("editor"); toast(`Opened ${x.label}. It is added to My designs when you change it.`); };
  return (
    <PageFrame title="My designs" actions={<>
      {me?.user && <Button onClick={() => setState({ savedOpen: "list" })}>Team designs</Button>}
      <FilePicker render={(choose) => <Button onClick={() => { keepLasting(); choose(); }}>Import</Button>} />
      <Button variant="primary" onClick={() => { keepLasting(); go("new"); }}>New design</Button>
    </>}>
      <Backup />
      {unread > 0 && <p role="note" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-950">{unread} design{unread === 1 ? "" : "s"} in this browser could not be opened by this version of SystemCraft. Nothing was deleted. Reload the page to get the newest version.</p>}
      {designs.length
        ? <ul aria-label="Designs" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{designs.map((d) => <DesignCard key={d.id} d={d} open={d.id === mine} />)}</ul>
        : <p className={`px-4 py-8 text-center text-sm text-slate-600 ${CARD}`}>No designs yet. Start a new one, or open an example and change it.</p>}
      <section>
        <h2 className="text-base font-semibold">Examples</h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{EXAMPLES.map((x) => <li key={x.id}><button className={CHOICE} onClick={() => example(x)}><Choice title={x.label} /></button></li>)}</ul>
      </section>
    </PageFrame>
  );
}
