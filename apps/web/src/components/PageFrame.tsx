// The frame of every page beside the editor: a heading that takes the focus, its buttons, and the content.
import { useEffect, useRef, type ReactNode } from "react";

/** true once a page of the app has been opened from another one: the first page leaves the focus to the browser */
let moved = false;
export const pageMoved = () => { moved = true; };

export function PageFrame({ title, actions, children, wide }: { title: string; actions?: ReactNode; children: ReactNode; wide?: boolean }) {
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (moved) h1.current?.focus({ preventScroll: true }); }, []);
  return (
    <main className="sc-scroll absolute inset-0 overflow-y-auto bg-slate-50 text-slate-900 print:static print:overflow-visible print:bg-white">
      <div className={`mx-auto space-y-6 px-4 pb-16 pt-6 sm:px-6 ${wide ? "max-w-6xl" : "max-w-5xl"}`}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <h1 ref={h1} tabIndex={-1} className="text-2xl font-semibold tracking-tight focus:outline-none">{title}</h1>
          {actions && <div className="flex flex-wrap items-center gap-2 sm:ml-auto print:hidden">{actions}</div>}
        </div>
        {children}
      </div>
    </main>
  );
}

export const CARD = "rounded-2xl border border-slate-200 bg-white";

/** A large button or link with a title and what it does. */
export const Choice = ({ title, text }: { title: string; text?: string }) => (
  <><span className="block text-sm font-semibold text-slate-900 group-hover:text-indigo-700">{title}</span>{text && <span className="mt-0.5 block text-[13px] leading-relaxed text-slate-600">{text}</span>}</>
);
export const CHOICE = `group block w-full px-4 py-3.5 text-left hover:border-indigo-300 ${CARD}`;
