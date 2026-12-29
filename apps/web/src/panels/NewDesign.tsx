// New design: from a description, blank, or from a file.
import { emptyDesign, go, loadArch } from "../store";
import { FilePicker } from "../files";
import { CARD, Choice, CHOICE, PageFrame } from "../components/PageFrame";
import { PageLink } from "../components/Header";
import { DraftPanel } from "./ai/Draft";

export function NewDesignPage() {
  const blank = () => { loadArch(emptyDesign(), { fit: true }); go("editor"); };
  return (
    <PageFrame title="New design" actions={<PageLink to="designs" className="rounded-lg px-1 py-1 text-sm font-medium text-indigo-700 hover:underline">Back to My designs</PageLink>}>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section className={`${CARD} pt-4`}>
          <h2 className="px-4 text-base font-semibold">Describe it</h2>
          <DraftPanel />
        </section>
        <section>
          <h2 className="text-base font-semibold">Start another way</h2>
          <ul className="mt-3 space-y-3">
            <li><button className={CHOICE} onClick={blank}><Choice title="Blank canvas" text="Add and connect the components yourself." /></button></li>
            <li><FilePicker render={(choose) => <button className={CHOICE} onClick={choose}><Choice title="Import a file" text="A design file, a Terraform plan, a Compose file or an AWS export. It is read in your browser." /></button>} /></li>
            <li><PageLink to="designs" className={CHOICE}><Choice title="Start from an example" text="Open one under My designs, and change it." /></PageLink></li>
          </ul>
        </section>
      </div>
    </PageFrame>
  );
}
