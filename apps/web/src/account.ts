// Accounts, teams and saved designs in the browser. Everything here is switched off (and nothing is shown) when the
// server has no accounts, or when there is no server.
import type { DesignSummary } from "@systemcraft/shared";
import { api, ApiError, errorText } from "./api";
import { removeKey } from "./aiKey";
import { clearTeamWork, getState, go, loadArch, normalizeArch, openNow, savedForTeam, setState, toast } from "./store";

/** `#open=<design id>` and `#invite=<token>`, read once before the store rewrites the address. */
const flag = (name: string): string | null => {
  if (typeof window === "undefined") return null;
  const parts = window.location.hash.replace(/^#/, "").split("&");
  const hit = parts.find((p) => p.startsWith(`${name}=`));
  if (!hit) return null;
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}#${parts.filter((p) => p !== hit).join("&")}`);
  return hit.slice(name.length + 1);
};
/** An invitation waits here while its reader signs in: in an address it would reach logs on the way. */
const SS_INVITE = "systemcraft.invite";
const waiting = (): string | null => { try { const t = sessionStorage.getItem(SS_INVITE); sessionStorage.removeItem(SS_INVITE); return t; } catch { return null; } };
let openOnStart = flag("open"), inviteOnStart = flag("invite") ?? (typeof window === "undefined" ? null : waiting());

export const signInUrl = (after = "/") => `/auth/login?return=${encodeURIComponent(after)}`;
export const designLink = (id: string) => `${window.location.origin}/#open=${id}`;
export const inviteLink = (token: string) => `${window.location.origin}/#invite=${token}`;

export async function startAccount(): Promise<void> {
  try {
    const me = await api.me();
    setState({ me });
    if (!me.accounts) return;
    if (!me.user) {
      // a link to a design or an invitation needs an account: sign in, then come back to it
      if (inviteOnStart) try { sessionStorage.setItem(SS_INVITE, inviteOnStart); } catch { /* they follow the link again after signing in */ }
      if (inviteOnStart || openOnStart) window.location.assign(signInUrl(openOnStart ? `/#open=${openOnStart}` : "/"));
      return;
    }
    if (inviteOnStart) {
      const token = inviteOnStart; inviteOnStart = null;
      await api.acceptInvite(token);
      const joined = await api.me();
      setState({ me: joined });
      toast(`You joined ${joined.org?.name}.`);
    }
    if (openOnStart) { const id = openOnStart; openOnStart = null; await openSaved(id); }
  } catch (e) {
    if (e instanceof ApiError && e.offline) return; // the server chip already says so
    toast(errorText(e), "error");
  }
}

/** A design or invitation link followed in a tab that is already open. */
if (typeof window !== "undefined") window.addEventListener("hashchange", () => {
  openOnStart = flag("open"); inviteOnStart = flag("invite");
  if (openOnStart || inviteOnStart) void startAccount();
});

export async function openSaved(id: string, version?: number): Promise<void> {
  const d = await api.savedDesign(id, version);
  loadArch(normalizeArch(d.architecture), { fit: true, team: true });
  // an older version is opened on top of the latest one, so saving it brings it back as a new version
  setState({ saved: { id: d.id, name: d.name, version: d.version, arch: version && version !== d.version ? null : getState().arch }, savedOpen: false });
  go("editor");
  toast(version && version !== d.version ? `Opened version ${version} of ${d.name}. Save it to make it the latest.` : `Opened ${d.name}.`);
}

/** Save a new version of the design that is open. False when it has never been saved, so the caller asks for a name. */
export async function saveCurrent(note = ""): Promise<boolean> {
  const { saved, arch } = getState(), from = openNow();
  if (!saved) return false;
  const r = await api.saveDesign(saved.id, { baseVersion: saved.version, architecture: arch, note });
  savedForTeam(from, { id: saved.id, name: saved.name, version: r.version });
  toast(r.saved ? `Saved ${saved.name}, version ${r.version}.` : "Nothing has changed since the last save.");
  return true;
}

export async function saveAs(projectId: string, name: string): Promise<DesignSummary> {
  const from = openNow(), d = await api.createDesign({ projectId, name, architecture: from.arch, note: "" });
  savedForTeam(from, { id: d.id, name: d.name, version: d.version });
  setState({ savedOpen: false });
  toast(`Saved ${d.name}.`);
  return d;
}

export async function switchTeam(id: string): Promise<void> {
  await api.switchOrg(id);
  setState({ me: await api.me(), saved: null });
}

/** Leaves nothing of the account behind: the team's designs, the AI key, and the answers on the page. */
function forget(): void {
  clearTeamWork();
  removeKey();
  window.location.reload();
}

export async function signOut(everywhere = false): Promise<void> {
  await api.signOut(everywhere);
  forget();
}

/** Asks first when the team's designs have edits that sign-out would remove. */
export function askSignOut(everywhere = false): Promise<void> | void {
  const { saved, arch, mine, designs } = getState(), dirty = !!saved && saved.arch !== arch;
  // a team's design is in My designs only while it has edits that the team does not have
  const others = designs.filter((d) => d.team && !(dirty && d.id === mine)).map((d) => d.arch.name || "Untitled design");
  if (!dirty && !others.length) return signOut(everywhere);
  const run = (fn: () => Promise<unknown>) => () => void fn().catch((e) => toast(errorText(e), "error"));
  if (others.length) {
    toast(`${[...(dirty ? [saved.name] : []), ...others].join(", ")}: changes to your team's designs are not saved for the team. Signing out removes them from this browser.`, "info", [
      { label: "Show them", run: () => { go("designs"); setState({ toast: null }); } },
      { label: "Sign out without saving", run: run(() => signOut(everywhere)) },
    ]);
    return;
  }
  toast(`${saved!.name} has changes that are not saved. Signing out removes them from this browser.`, "info", [
    { label: "Save and sign out", run: run(async () => { await saveCurrent(); await signOut(everywhere); }) },
    { label: "Sign out without saving", run: run(() => signOut(everywhere)) },
  ]);
}

export async function deleteAccount(email: string): Promise<void> {
  await api.deleteMe(email);
  forget();
}

export async function leaveTeam(userId: string): Promise<void> {
  await api.removeMember(userId);
  clearTeamWork();
  setState({ me: await api.me(), teamOpen: false });
}
