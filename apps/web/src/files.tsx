// Opening files: a design, a backup, Terraform, Compose or an AWS export. They are read in the browser.
import { useRef, type ReactNode } from "react";
import { go, isBackup, loadOwn, normalizeArch, restoreBackup, safeRun, toast } from "./store";
import { importCode, looksLikeCode, readText } from "./panels/Import";

export async function openFile(f: File): Promise<void> {
  try {
    const text = await readText(f);
    if (looksLikeCode(f.name, text)) { await importCode(f.name, text); return; }
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { throw new Error("this isn't a design file. Choose a design saved from SystemCraft, a Terraform plan, a Compose file or an AWS export."); }
    if (isBackup(raw)) {
      const r = restoreBackup(raw), rest = [r.had && `${r.had} already here`, r.unreadable && `${r.unreadable} could not be read`, r.noRoom && `no room for ${r.noRoom}: delete some versions first`].filter(Boolean).join(", ");
      toast(`Restored ${r.added} ${r.added === 1 ? "design" : "designs and versions"}${rest ? ` (${rest})` : ""}.`, r.unreadable || r.noRoom ? "error" : "info");
      return;
    }
    const a = normalizeArch(raw);
    const odd = (raw as { nodes: { tier?: { replicas?: unknown } }[] }).nodes.flatMap((n, i) => (n.tier?.replicas !== undefined && !(Number(n.tier.replicas) >= 1) ? [a.nodes[i].label ?? a.nodes[i].id] : []));
    loadOwn(a); go("editor");
    const errors = safeRun(a, { skipReliability: true, skipDigest: true }).issues.filter((i) => i.severity === "error").length;
    if (errors) toast(`Imported ${a.name ?? a.id}, but it has ${errors} error${errors > 1 ? "s" : ""} to fix before it can run. They are listed in the Summary.`, "error");
    else if (odd.length) toast(`Imported ${a.name ?? a.id}. The file gave ${odd.join(", ")} fewer than one replica, so ${odd.length > 1 ? "each has" : "it has"} one now.`, "error");
    else toast(`Imported ${a.name ?? a.id} (${a.nodes.length} components).`);
  } catch (e) {
    toast(`Import failed: ${(e as Error).message}`, "error");
  }
}

/** A button that opens the file chooser. */
export function FilePicker({ render }: { render: (choose: () => void) => ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      {render(() => ref.current?.click())}
      <input ref={ref} type="file" aria-label="Design file" tabIndex={-1} accept="application/json,.json,.yml,.yaml" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void openFile(f); e.target.value = ""; }} />
    </>
  );
}
