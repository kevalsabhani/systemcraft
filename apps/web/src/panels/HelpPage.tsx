// Help: the tour, the guide, the limits, a way to report a problem, and what happens to your data.
import { go, setState, useStore } from "../store";
import { Choice, CHOICE, PageFrame } from "../components/PageFrame";

export function HelpPage() {
  const health = useStore((s) => (s.server.status === "online" ? s.server.health : null));
  const doc = (href: string, title: string, text: string) => <li><a className={CHOICE} href={href} target="_blank" rel="noopener"><Choice title={title} text={text} /></a></li>;
  return (
    <PageFrame title="Help">
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li><button className={CHOICE} onClick={() => { go("editor"); setState({ tour: 0 }); }}><Choice title="Take the tour" text="Five short steps, in the editor." /></button></li>
        {doc("/guide.html", "User guide", "Draw a design, read the results, and use the AI features with your own key.")}
        {doc("/limits.html", "Known limits", "What this beta covers, how prices are kept, and which parts are experimental.")}
        {health?.reportUrl && doc(health.reportUrl, "Report a problem", "Tell us what went wrong or what would help. Your design and key are not sent.")}
        {doc("/privacy.html", "Your data", "What is stored, where, and for how long.")}
        {doc("/THIRD-PARTY-NOTICES.txt", "Open source notices", "The licenses of the software inside this app.")}
      </ul>
      <p className="text-[13px] text-slate-600">{health && <>Version {health.version}. </>}Not affiliated with Amazon Web Services, Microsoft or Anthropic.</p>
    </PageFrame>
  );
}
