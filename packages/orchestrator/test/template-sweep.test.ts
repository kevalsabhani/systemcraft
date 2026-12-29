import { describe, expect, it } from "vitest";
import { SAMPLES } from "@systemcraft/engine";
import { advisor } from "../src/ai";

// What the app answers without a model goes through the same gate as a model's words. A sentence of ours that the gate
// refuses is dropped, so each sample is asked the usual questions at several traffic levels, and none may be refused.
const AT = ["", " at a 4x surge", " if traffic grows 5x for good"];
const ASK = ["What is the cheapest fix", "Can we survive, and what is the cheapest fix", "How do I cut the bill", "What breaks first", "How can I lower latency", "Should I add a replica", "Should we move the database to NoSQL",
  "Would a cache help", "Is a queue worth it", "Which part costs the most", "What is the cheapest design under $400", "Can it survive losing a machine", "Is it fast enough for a 200 ms limit"];

describe("answers written by code pass the gate", async () => {
  for (const { id, build } of SAMPLES.filter((s) => s.id !== "w1-cache-aside")) it.each(AT)(`${id}%s`, async (at) => {
    const refused: string[] = [];
    let asked = "";
    const traces = { kind: "memory" as const, async append(r: { payload?: unknown }) { const p = r.payload as { kind?: string; data?: { violations?: { rule: string; token: string }[] } } | undefined; if (p?.kind === "template_refused") refused.push(`${asked}: ${p.data?.violations?.map((v) => `${v.rule} ${v.token}`).join("; ")}`); }, async recent() { return []; }, async byAiRun() { return []; } };
    for (const q of ASK) {
      asked = `${q}${at}?`;
      const r = await advisor({ session: "template-sweep-1", traces } as never, build(), asked);
      expect(r.markdown ?? r, asked).toBeTruthy();
    }
    expect(refused).toEqual([]);
  }, 120_000);
});
