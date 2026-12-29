// The production profile in the web app: the worksheet re-checks every figure, and the profile survives saving.
import { describe, it, expect } from "vitest";
import { SAMPLES, applyAll, describeMutation, runEngine, sampleW1 } from "@systemcraft/engine";
import type { Profile } from "@systemcraft/shared";
import { buildProof } from "../src/proveit";
import { designDiff } from "../src/diff";

describe("Prove it adds up", () => {
  for (const profile of ["standard", "advanced", "production"] as Profile[]) for (const s of SAMPLES)
    it(`${s.id}, ${profile}: every re-checked figure matches, with data sent out and an extra cost`, () => {
      const a = s.build();
      a.profile = profile;
      a.workload.includeTransferOut = true;
      a.lineItems = [{ priceId: "secrets", quantity: 3 }];
      const p = buildProof(a, runEngine(a));
      expect(p.groups.flatMap((g) => g.lines.filter((l) => l.ok === false).map((l) => `${g.title}: ${l.label}`))).toEqual([]);
      expect(p.checked).toBeGreaterThan(10);
    });
});

it("a changed log volume shows up when two designs are compared", () => {
  const a = SAMPLES[0].build(), b = SAMPLES[0].build();
  b.workload.logKbPerRequest = 2;
  expect(designDiff(a, b)).toEqual([{ kind: "set_workload", key: "logKbPerRequest", value: 2 }]);
});

it("shows a changed request mix, billing unit or measured percentile, and applying the changes gives the same design", () => {
  const a = sampleW1(), b = structuredClone(a), db = (x: typeof a) => x.nodes.find((n) => n.type === "relational_db")!;
  a.nodes.push({ id: "waf1", type: "firewall", tier: { instanceSize: "waf.acl", replicas: 1 }, config: {} }); b.nodes.push({ id: "waf1", type: "firewall", tier: { instanceSize: "waf.acl", replicas: 1 }, config: { units: { rules: 12 } } });
  db(a).config.work = { reads: 3, writes: 1 }; db(b).config.work = { reads: 3, cpuMs: 2 }; db(b).config.observedLatency = { p99: 6 };
  const muts = designDiff(a, b);
  expect(muts.map((m) => describeMutation(m, a))).toEqual(["Clear writes per request of Bookings database", "Set CPU milliseconds per request of Bookings database to 2", "Set the measured p99 (× the mean) of Bookings database to 6", expect.stringMatching(/^Set .*rules.* of waf1 to 12$/i)]);
  const back = applyAll(a, muts); expect(back.ok && designDiff(back.arch, b)).toEqual([]);
});
