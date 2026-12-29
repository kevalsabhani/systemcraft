// The pages of the app and their addresses. The server answers every one of them with the same document.
export type Page = "editor" | "designs" | "new" | "compare" | "report" | "help";

export const PAGES: Record<Page, { path: string; title: string }> = {
  editor: { path: "/", title: "Editor" },
  designs: { path: "/designs", title: "My designs" },
  new: { path: "/new", title: "New design" },
  compare: { path: "/compare", title: "Compare" },
  report: { path: "/report", title: "Report" },
  help: { path: "/help", title: "Help" },
};
/** in the menu; New design opens from My designs */
export const MENU: Page[] = ["editor", "designs", "compare", "report", "help"];

/** The page at an address. Anything unknown is the editor. */
export function pageAt(pathname: string | undefined): Page {
  const path = (pathname ?? "/").replace(/\/+$/, "") || "/";
  return (Object.keys(PAGES) as Page[]).find((p) => PAGES[p].path === path) ?? "editor";
}
