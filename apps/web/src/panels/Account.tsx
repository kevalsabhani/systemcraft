// Sign-in button, account menu, the saved-designs window and the team window.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AuditEntry, DesignSummary, DesignVersion, Member, OrgSettings, Project, Role } from "@systemcraft/shared";
import { api, errorText, type Invite } from "../api";
import { askSignOut, deleteAccount, designLink, inviteLink, leaveTeam, openSaved, saveAs, saveCurrent, signInUrl, startAccount, switchTeam } from "../account";
import { normalizeArch, sendToCompare, setState, toast, useStore } from "../store";
import { Badge, Button, ErrorNote, Field, FieldInput, Modal, NumInput, Select, Spinner, VerdictBadge } from "../components/ui";
import { GLASS, Segmented } from "../components/kit";
import { copyText, download, fmt, money } from "../format";

const INPUT = "w-full rounded-lg border border-slate-200 bg-white/80 px-2.5 py-1.5 text-sm focus:border-indigo-300 focus:outline-none";
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const ROLES: { value: Role; label: string }[] = [{ value: "viewer", label: "Viewer" }, { value: "editor", label: "Editor" }, { value: "owner", label: "Owner" }];
const canEdit = (r?: Role) => r === "owner" || r === "editor";

/** Runs an action, showing its error in the window, and says when one is under way. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }, []);
  return { busy, error, run };
}

export function SaveButton() {
  const me = useStore((s) => s.me), saved = useStore((s) => s.saved), arch = useStore((s) => s.arch);
  const [busy, setBusy] = useState(false);
  if (!me?.user || !canEdit(me.org?.role)) return null;
  const dirty = !saved || saved.arch !== arch;
  const save = async () => {
    setBusy(true);
    try { if (!(await saveCurrent())) setState({ savedOpen: "save" }); } catch (e) { toast(errorText(e), "error"); } finally { setBusy(false); }
  };
  return (
    <Button size="sm" variant="ghost" disabled={busy || !arch.nodes.length || !dirty} onClick={save} title={saved ? `${saved.name}, version ${saved.version}${dirty ? ", with unsaved changes" : ""}` : "Save this design for your team"}>
      {busy ? "Saving…" : dirty ? "Save" : "Saved"}
    </Button>
  );
}

export function AccountMenu() {
  const me = useStore((s) => s.me);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { void startAccount(); }, []);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", away); window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  if (!me?.accounts) return null;
  if (!me.user) return <Button size="sm" variant="ghost" onClick={() => window.location.assign(signInUrl(`/${window.location.hash}`.length > 500 ? "/" : `/${window.location.hash}`))}>Sign in</Button>;
  const item = (label: string, fn: () => unknown, active = false) => (
    <button className="flex w-full items-center justify-between px-3.5 py-2 text-left text-sm text-slate-800 hover:bg-slate-100" onClick={() => { setOpen(false); Promise.resolve(fn()).catch((e) => toast(errorText(e), "error")); }}>
      <span className="truncate">{label}</span>{active && <span className="text-xs text-slate-600">current</span>}
    </button>
  );
  return (
    <div className="relative" ref={ref}>
      <button className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-800" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`Account: ${me.user.name}`} title={`${me.user.name}, ${me.org?.name}`}>
        {me.user.name.split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase()}
      </button>
      {open && (
        <div className={`sc-pop absolute right-0 top-full z-50 mt-3 w-64 overflow-hidden rounded-2xl py-1 ${GLASS}`}>
          <div className="px-3.5 pb-2 pt-2 text-sm"><div className="font-medium text-slate-900">{me.user.name}</div><div className="truncate text-xs text-slate-600">{me.user.email}</div></div>
          <div className="border-t border-slate-200 px-3.5 pb-1 pt-2 text-xs font-medium text-slate-600">Team</div>
          {me.orgs?.map((o) => <div key={o.id}>{item(o.name, () => (o.id === me.org?.id ? undefined : switchTeam(o.id)), o.id === me.org?.id)}</div>)}
          {item("Manage the team", () => setState({ teamOpen: true }))}
          <div className="my-1 border-t border-slate-200" />
          {item("Your account", () => setState({ accountOpen: true }))}
          {item("Sign out", () => askSignOut())}
        </div>
      )}
    </div>
  );
}

const Figures = ({ s }: { s: DesignSummary["summary"] }) => (
  <span className="flex items-center gap-2 text-xs tabular-nums text-slate-600"><VerdictBadge verdict={s.verdict} />{s.monthlyCost !== null && <span>{money(s.monthlyCost, true)}</span>}{s.latencyMs !== null && <span>{fmt(s.latencyMs, "ms")}</span>}</span>
);

function History({ d, editable }: { d: DesignSummary; editable: boolean }) {
  const [list, setList] = useState<DesignVersion[] | null>(null);
  const { error, run } = useAction();
  useEffect(() => { void run(async () => setList((await api.versions(d.id)).versions)); }, [d.id, d.version, run]);
  return (
    <div className="mt-2 border-t border-slate-200/70 pt-2">
      {error && <ErrorNote>{error}</ErrorNote>}
      {!list && !error && <Spinner label="Loading versions" />}
      <ul className="space-y-1.5">
        {list?.map((v) => (
          <li key={v.n} className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span className="w-16 font-medium text-slate-800">Version {v.n}</span><Figures s={v.summary} />
            <span className="min-w-0 flex-1 truncate">{v.by}, {when(v.at)}{v.note && `: ${v.note}`}</span>
            <Button size="xs" variant="ghost" onClick={() => run(() => openSaved(d.id, v.n))} title={editable && v.n !== d.version ? "Open it; saving then makes it the latest version" : undefined}>Open</Button>
            <Button size="xs" variant="ghost" onClick={() => run(async () => { sendToCompare(`${d.name} v${v.n}`, normalizeArch((await api.savedDesign(d.id, v.n)).architecture), true); setState({ savedOpen: false }); })}>Compare with the canvas</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function SavedDesigns() {
  const open = useStore((s) => s.savedOpen), me = useStore((s) => s.me), arch = useStore((s) => s.arch), current = useStore((s) => s.saved);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [designs, setDesigns] = useState<DesignSummary[]>([]);
  const [project, setProject] = useState("");
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [newProject, setNewProject] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const editable = canEdit(me?.org?.role);
  const load = useCallback(async () => {
    const [p, d] = await Promise.all([api.projects(), api.savedDesigns()]);
    setProjects(p.projects); setDesigns(d.designs);
    setProject((x) => (p.projects.some((q) => q.id === x) ? x : p.projects[0]?.id ?? ""));
  }, []);
  useEffect(() => { if (open) { setName(arch.name ?? ""); setShown(null); setSure(null); void run(load); } }, [open, me?.org?.id, load, run]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = designs.filter((d) => d.projectId === project && d.name.toLowerCase().includes(query.toLowerCase()));
  return (
    <Modal open={!!open} onClose={() => setState({ savedOpen: false })} title={open === "save" ? "Save this design for your team" : `Designs of ${me?.org?.name ?? "your team"}`} wide>
      {error && <div className="mb-3"><ErrorNote>{error}</ErrorNote></div>}
      {!projects ? !error && <Spinner label="Loading" /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Select ariaLabel="Project" className="!border-slate-200" value={project} onChange={setProject} options={projects.map((p) => ({ value: p.id, label: `${p.name} (${p.designs})` }))} />
            {editable && (newProject === null
              ? <Button size="xs" variant="ghost" onClick={() => setNewProject("")}>New project</Button>
              : <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { const p = await api.createProject(newProject); setNewProject(null); await load(); setProject(p.id); }); }}>
                  <input autoFocus className={INPUT} placeholder="Project name" aria-label="Project name" value={newProject} onChange={(e) => setNewProject(e.target.value)} maxLength={120} />
                  <Button size="xs" type="submit" disabled={busy || !newProject.trim()}>Create</Button>
                </form>)}
            {open !== "save" && <input className={`${INPUT} ml-auto !w-48`} placeholder="Find a design" aria-label="Find a design" value={query} onChange={(e) => setQuery(e.target.value)} />}
          </div>
          {open === "save" ? (
            <form className="mt-4" onSubmit={(e) => { e.preventDefault(); void run(() => saveAs(project, name)); }}>
              <Field label="Name"><FieldInput autoFocus className={INPUT} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
              <Button type="submit" variant="primary" disabled={busy || !name.trim()}>Save</Button>
              <p className="mt-3 text-xs text-slate-600">Everyone in {me?.org?.name} can open it. Each save keeps the version before it.</p>
            </form>
          ) : (
            <ul className="mt-3 divide-y divide-slate-200/70">
              {!list.length && <li className="py-6 text-center text-sm text-slate-600">{query ? "No design matches." : "No designs in this project yet."}</li>}
              {list.map((d) => (
                <li key={d.id} className="py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="min-w-0 truncate text-left text-sm font-medium text-slate-900 hover:text-indigo-700" onClick={() => run(() => openSaved(d.id))}>{d.name}</button>
                    {current?.id === d.id && <Badge tone="blue">open</Badge>}
                    <Figures s={d.summary} />
                    <span className="ml-auto flex items-center gap-1">
                      <Button size="xs" variant="ghost" onClick={() => setShown(shown === d.id ? null : d.id)} aria-expanded={shown === d.id}>History</Button>
                      <Button size="xs" variant="ghost" onClick={async () => toast((await copyText(designLink(d.id))) ? "Link copied. Only your team can open it." : designLink(d.id))}>Copy link</Button>
                      {editable && (sure === d.id
                        ? <Button size="xs" variant="danger" disabled={busy} onClick={() => run(async () => { await api.deleteDesign(d.id); if (current?.id === d.id) setState({ saved: null }); await load(); })}>Delete for everyone</Button>
                        : <Button size="xs" variant="ghost" onClick={() => setSure(d.id)}>Delete</Button>)}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-600">Version {d.version}, saved by {d.updatedBy}, {when(d.updatedAt)}</div>
                  {d.now && (d.now.monthlyCost !== d.summary.monthlyCost || d.now.verdict !== d.summary.verdict) && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-xs text-amber-950">Prices or formulas have changed since it was saved. It is now <Figures s={d.now} /></div>
                  )}
                  {shown === d.id && <History d={d} editable={editable} />}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Modal>
  );
}

function People({ owner, me }: { owner: boolean; me: string }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const { busy, error, run } = useAction();
  const load = useCallback(async () => { const r = await api.members(); setMembers(r.members); setInvites(r.invites); }, []);
  useEffect(() => { void run(load); }, [run, load]);
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await load(); });
  return (
    <>
      {error && <div className="mb-3"><ErrorNote>{error}</ErrorNote></div>}
      {!members && !error && <Spinner label="Loading" />}
      <ul className="divide-y divide-slate-200/70">
        {members?.map((m) => (
          <li key={m.userId} className="flex items-center gap-3 py-2 text-sm">
            <span className="min-w-0 flex-1"><span className="font-medium text-slate-900">{m.name}</span>{m.userId === me && <span className="text-slate-600"> (you)</span>}<span className="block truncate text-xs text-slate-600">{m.email}</span></span>
            {owner ? <Select ariaLabel={`Role of ${m.name || m.email}`} className="!border-slate-200" value={m.role} disabled={busy} onChange={(r) => act(() => api.setRole(m.userId, r))} options={ROLES} /> : <Badge>{m.role}</Badge>}
            {m.userId === me && members.length > 1 && (leaving
              ? <Button size="xs" variant="danger" disabled={busy} onClick={() => run(() => leaveTeam(me))}>Leave now</Button>
              : <Button size="xs" variant="ghost" onClick={() => setLeaving(true)}>Leave team</Button>)}
            {owner && m.userId !== me && <Button size="xs" variant="danger" disabled={busy} onClick={() => act(() => api.removeMember(m.userId))}>Remove</Button>}
          </li>
        ))}
        {invites.map((i) => (
          <li key={i.id} className="flex items-center gap-3 py-2 text-sm text-slate-600">
            <span className="min-w-0 flex-1 truncate">{i.email}<span className="block text-xs text-slate-600">Invited as {i.role}, until {when(i.expiresAt)}</span></span>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => act(() => api.withdrawInvite(i.id))}>Withdraw</Button>
          </li>
        ))}
      </ul>
      {owner && (
        <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api.invite(email, role); setLink({ email, url: inviteLink(r.token) }); setEmail(""); }); }}>
          <input type="email" required className={`${INPUT} !w-64`} placeholder="Email address" aria-label="Email address to invite" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Select ariaLabel="Role" className="!border-slate-200" value={role} onChange={setRole} options={ROLES} />
          <Button type="submit" disabled={busy || !email}>Create invitation</Button>
        </form>
      )}
      {link && (
        <div className="mt-3 rounded-lg bg-indigo-50 p-3 text-sm text-indigo-950">
          Send this link to {link.email}. It works once, for that address only, and is not shown again.
          <div className="mt-2 flex items-center gap-2"><input readOnly className={INPUT} value={link.url} aria-label="Invitation link" onFocus={(e) => e.target.select()} /><Button size="xs" onClick={async () => toast((await copyText(link.url)) ? "Invitation link copied." : "Copy the link from the box.")}>Copy</Button></div>
        </div>
      )}
    </>
  );
}

function Settings({ owner }: { owner: boolean }) {
  const [s, setS] = useState<OrgSettings | null>(null);
  const [confirm, setConfirm] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => { void run(async () => setS(await api.team())); }, [run]);
  if (!s) return error ? <ErrorNote>{error}</ErrorNote> : <Spinner label="Loading" />;
  return (
    <>
      {error && <div className="mb-3"><ErrorNote>{error}</ErrorNote></div>}
      {owner && (
        <>
          <form onSubmit={(e) => { e.preventDefault(); void run(async () => { await api.updateTeam({ name: s.name, retentionDays: s.retentionDays }); setState({ me: await api.me() }); toast("Team settings saved."); }); }}>
            <Field label="Team name"><FieldInput className={INPUT} value={s.name} maxLength={120} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
            <Field label="Days to keep AI history"><NumInput className="!border-slate-200" label="Days to keep AI history" min={1} max={3650} step={1} value={s.retentionDays} onChange={(v) => setS({ ...s, retentionDays: v ?? 90 })} /></Field>
            <Button type="submit" variant="primary" disabled={busy || !s.name.trim()}>Save settings</Button>
          </form>
          <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-4">
            <Button disabled={busy} onClick={() => run(async () => download(`${s.name.replace(/[^a-z0-9_-]+/gi, "_")}.export.json`, JSON.stringify(await api.exportTeam(), null, 2)))}>Download all team data</Button>
          </div>
          <div className="mt-4 rounded-lg border border-rose-200 p-3">
            <p className="text-sm text-slate-700">Deleting the team removes its designs, versions and history for everyone. This cannot be undone. Type <b>{s.name}</b> to confirm.</p>
            <div className="mt-2 flex gap-2"><input className={`${INPUT} !w-64`} aria-label="Team name to confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} /><Button variant="danger" disabled={busy || confirm !== s.name} onClick={() => run(async () => { await api.deleteTeam(confirm); setState({ me: await api.me(), saved: null, teamOpen: false }); toast("The team was deleted."); })}>Delete the team</Button></div>
          </div>
        </>
      )}
    </>
  );
}

export function AccountWindow() {
  const open = useStore((s) => s.accountOpen), me = useStore((s) => s.me);
  const [confirm, setConfirm] = useState("");
  const { busy, error, run } = useAction();
  useEffect(() => { if (open) setConfirm(""); }, [open]);
  if (!open || !me?.user) return null;
  const { name, email } = me.user;
  const part = "mt-5 border-t border-slate-200/70 pt-4 text-sm text-slate-700";
  return (
    <Modal open onClose={() => setState({ accountOpen: false })} title="Your account">
      {error && <div className="mb-3"><ErrorNote>{error}</ErrorNote></div>}
      <p className="text-sm text-slate-700"><b className="text-slate-900">{name}</b><br />{email}</p>
      <div className={part}>
        <p>Your sign-ins, activity and AI history, in one file. An owner can download a team's designs under Manage the team.</p>
        <div className="mt-2"><Button disabled={busy} onClick={() => run(async () => download("my-systemcraft-data.json", JSON.stringify(await api.exportMe(), null, 2)))}>Download my data</Button></div>
      </div>
      <div className={part}>
        <p>Ends your sessions in every browser, including this one.</p>
        <div className="mt-2"><Button disabled={busy} onClick={() => run(async () => { setState({ accountOpen: false }); await askSignOut(true); })}>Sign out everywhere</Button></div>
      </div>
      <div className="mt-5 rounded-lg border border-rose-200 p-3">
        <p className="text-sm text-slate-700">Deleting your account removes your data, and every team that has no other member, with its designs. Designs in other teams stay. This cannot be undone. Type <b>{email}</b> to confirm.</p>
        <div className="mt-2 flex flex-wrap gap-2"><input className={`${INPUT} !w-64`} aria-label="Email address to confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} /><Button variant="danger" disabled={busy || confirm !== email} onClick={() => run(() => deleteAccount(email))}>Delete my account</Button></div>
      </div>
    </Modal>
  );
}

const ACTIONS: Record<string, string> = {
  "org.create": "created the team", "org.settings": "changed the team's settings", "org.export": "downloaded all team data", "project.create": "created project", "project.rename": "renamed project to", "project.delete": "deleted project",
  "design.create": "saved new design", "design.save": "saved", "design.rename": "renamed design to", "design.move": "moved design", "design.delete": "deleted design",
  "member.join": "joined as", "member.invite": "invited", "member.invite_withdrawn": "withdrew the invitation of", "member.role": "changed the role of", "member.remove": "removed",
  "ai.advisor": "asked the AI Advisor", "ai.report": "asked for a decision report", "ai.architect": "ran the AI Architect", "ai.constraints": "asked for suggested constraints", "ai.draft": "drafted a design with AI",
};

function Activity() {
  const [list, setList] = useState<AuditEntry[] | null>(null);
  const { error, run } = useAction();
  useEffect(() => { void run(async () => setList((await api.audit()).entries)); }, [run]);
  if (!list) return error ? <ErrorNote>{error}</ErrorNote> : <Spinner label="Loading" />;
  return <ul className="divide-y divide-slate-200/70">{list.map((e, i) => <li key={i} className="flex gap-3 py-1.5 text-sm"><span className="w-40 shrink-0 text-xs leading-5 text-slate-600">{when(e.at)}</span><span className="min-w-0 break-words"><b className="font-medium">{e.actor}</b> {ACTIONS[e.action] ?? e.action} {e.target}</span></li>)}</ul>;
}

export function TeamWindow() {
  const open = useStore((s) => s.teamOpen), me = useStore((s) => s.me);
  const [tab, setTab] = useState<"people" | "settings" | "activity">("people");
  const owner = me?.org?.role === "owner";
  if (!open || !me?.org || !me.user) return null;
  const body: Record<typeof tab, ReactNode> = { people: <People owner={owner} me={me.user.id} />, settings: <Settings owner={owner} />, activity: owner ? <Activity /> : null };
  return (
    <Modal open onClose={() => setState({ teamOpen: false })} title={me.org.name} wide>
      <Segmented value={tab} onChange={setTab} className="mb-4" options={[{ value: "people", label: "People" }, { value: "settings", label: "Settings" }, ...(owner ? [{ value: "activity" as const, label: "Activity" }] : [])]} />
      <div key={me.org.id}>{body[tab]}</div>
    </Modal>
  );
}
