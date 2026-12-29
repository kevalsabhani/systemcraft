// Small line icons (24×24, stroke = currentColor). One per component role, plus a few UI glyphs.
import type { ReactNode } from "react";

const P: Record<string, ReactNode> = {
  entry: <><path d="M3 12h11" /><path d="M10 8l4 4-4 4" /><rect x="15" y="4" width="6" height="16" rx="1.5" /></>,
  gateway: <><path d="M4 20V9l8-5 8 5v11" /><path d="M9 20v-6h6v6" /></>,
  compute: <><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" /></>,
  datastore: <><ellipse cx="12" cy="5.5" rx="7" ry="2.5" /><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13" /><path d="M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" /></>,
  cache: <path d="M13 2L5 13h6l-1 9 8-11h-6l1-9z" />,
  queue: <><rect x="3" y="5" width="18" height="4" rx="1" /><rect x="3" y="10" width="18" height="4" rx="1" /><rect x="3" y="15" width="18" height="4" rx="1" /></>,
  consumer: <><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></>,
  realtime: <><path d="M4 8h14l-3-3" /><path d="M20 16H6l3 3" /></>,
  security: <><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" /><path d="M12 10v4" /></>,
  external: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c3 3 3 15 0 18-3-3-3-15 0-18" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  sliders: <><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>,
  alert: <><path d="M12 3l10 18H2L12 3z" /><path d="M12 10v5M12 18v.5" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></>,
  back: <path d="M15 5l-7 7 7 7" />,
  proof: <><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>,
  tidy: <><rect x="3" y="9" width="5" height="6" rx="1" /><rect x="16" y="4" width="5" height="6" rx="1" /><rect x="16" y="14" width="5" height="6" rx="1" /><path d="M8 12h4M16 7h-4v10h4" /></>,
  pulse: <path d="M3 12h4l3-7 4 14 3-7h4" />,
};

export function Icon({ name, size = 16, className = "" }: { name: string; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      {P[name] ?? <rect x="5" y="5" width="14" height="14" rx="2" />}
    </svg>
  );
}

/** Tinted square behind a role icon. */
export const ROLE_TINT: Record<string, string> = {
  entry: "bg-sky-100 text-sky-700", gateway: "bg-sky-100 text-sky-700", compute: "bg-indigo-100 text-indigo-700",
  datastore: "bg-teal-100 text-teal-700", cache: "bg-amber-100 text-amber-700", queue: "bg-fuchsia-100 text-fuchsia-700",
  consumer: "bg-indigo-100 text-indigo-700", realtime: "bg-sky-100 text-sky-700",
  security: "bg-rose-100 text-rose-700", external: "bg-slate-200 text-slate-700",
};

export function RoleIcon({ role, size = 28 }: { role: string; size?: number }) {
  return (
    <span className={`inline-flex shrink-0 items-center justify-center rounded-md ${ROLE_TINT[role] ?? "bg-slate-100 text-slate-600"}`} style={{ width: size, height: size }}>
      <Icon name={role} size={Math.round(size * 0.58)} />
    </span>
  );
}
