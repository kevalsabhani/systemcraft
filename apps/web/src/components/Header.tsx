// The bar at the top of every page: the menu, AI settings, feedback and the account.
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import { MENU, PAGES, type Page } from "../pages";
import { go, setState, useStore } from "../store";
import { AccountMenu } from "../panels/Account";
import { Button } from "./ui";
import { Icon } from "./Icon";

/** A link to a page of the app. A plain click stays in this tab without loading it again; any other opens as usual. */
export function PageLink({ to, children, onClick, ...rest }: { to: Page; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); onClick?.(e); go(to);
  };
  return <a href={PAGES[to].path} onClick={click} {...rest}>{children}</a>;
}

/** Shown only when the server cannot be reached; whether the AI is live is said where it matters, in AI Advisor. */
function ServerChip() {
  const server = useStore((s) => s.server);
  if (server.status !== "offline") return null;
  return <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-600" title="The SystemCraft server is not reachable. The editor, Scenarios and Optimize still run in your browser. AI Advisor and decision reports need the server."><span className="h-2 w-2 rounded-full bg-slate-400" />Offline</span>;
}

export function Header() {
  const page = useStore((s) => s.page), report = useStore((s) => (s.server.status === "online" ? s.server.health.reportUrl : undefined));
  const here = page === "new" ? "designs" : page;
  return (
    <header className="relative z-50 flex shrink-0 flex-wrap items-center gap-x-4 border-b border-slate-200 bg-white px-3 sm:px-4 print:hidden">
      <div className="flex h-12 items-center gap-2 max-sm:h-11">
        <PageLink to="editor" className="flex items-center gap-2 rounded-lg">
          <img src="/logo.svg" alt="" width={28} height={28} className="shrink-0" />
          <span className="text-[15px] font-semibold tracking-tight text-slate-900">SystemCraft</span>
        </PageLink>
        <a href="/limits.html" target="_blank" rel="noopener" title="What this beta covers, and what it does not" className="inline-flex min-h-6 items-center rounded-full bg-indigo-50 px-2 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100">Beta</a>
      </div>
      <nav aria-label="Pages" className="flex max-sm:order-last max-sm:-mx-1 max-sm:w-full max-sm:justify-between">
        {MENU.map((p) => (
          <PageLink key={p} to={p} aria-current={here === p ? "page" : undefined}
            className={`-mb-px flex h-12 items-center whitespace-nowrap border-b-2 px-3 text-sm max-sm:h-10 max-sm:px-1.5 max-sm:text-[13px] ${here === p ? "border-indigo-600 font-semibold text-slate-900" : "border-transparent font-medium text-slate-600 hover:text-slate-900"}`}>{PAGES[p].title}</PageLink>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-1">
        <ServerChip />
        <Button size="sm" variant="ghost" onClick={() => setState({ aiSettingsOpen: true })} aria-label="AI settings"><Icon name="sliders" size={15} /><span className="max-md:hidden">AI settings</span></Button>
        {report && <a href={report} target="_blank" rel="noopener" className="inline-flex min-h-8 items-center rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 max-lg:hidden">Send feedback</a>}
        <AccountMenu />
      </div>
    </header>
  );
}
