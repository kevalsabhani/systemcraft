// Browser session id and small storage helpers (no app imports, so api.ts and store.ts can both use them).

export function safeLS(): Storage | null {
  try { return typeof localStorage !== "undefined" ? localStorage : null; } catch { return null; }
}

export function uuid(): string {
  const c: Crypto | undefined = typeof crypto !== "undefined" ? crypto : undefined;
  // crypto.randomUUID only exists in secure contexts (https / localhost); fall back for plain-HTTP VMs.
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const LS_SESSION = "systemcraft.sessionId";
let cachedSession: string | null = null;

export function sessionId(): string {
  if (cachedSession) return cachedSession;
  const ls = safeLS();
  let id = ls?.getItem(LS_SESSION) ?? null;
  if (!id) { id = uuid(); try { ls?.setItem(LS_SESSION, id); } catch { /* quota / private mode */ } }
  cachedSession = id;
  return id;
}
