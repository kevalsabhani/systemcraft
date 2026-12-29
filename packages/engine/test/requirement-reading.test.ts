import { describe, expect, it } from "vitest";
import { buildForm, checkStated, chooseTemplate, parseRequirement, unreadQuantities } from "../src";

const read = (text: string) => { const c = checkStated(text, parseRequirement(text)); return buildForm(c.stated, c.diagnostics, text); };
const values = (text: string) => Object.fromEntries(read(text).stated.map((s) => [s.field, s.value]));

describe("requirements that are easy to misread", () => {
  it.each([
    ["Shop, 300 rps, latency under a quarter of a second.", { rps: 300, maxLatencyMs: 250 }],
    ["Shop, 300 rps, answers in half a second.", { rps: 300, maxLatencyMs: 500 }],
    ["Catalogue at 900 rps with nine reads for every write.", { rps: 900, readPct: 90 }],
    ["Catalogue at 900 rps, 9 reads per write.", { rps: 900, readPct: 90 }],
    ["Ledger at 100 rps with 3 writes for every read.", { rps: 100, readPct: 25 }],
    ["Catalogue at 900 rps, read to write ratio of 9:1.", { rps: 900, readPct: 90 }],
    ["Ledger at 100 rps with a write/read ratio of 3:1.", { rps: 100, readPct: 25 }],
    ["Food orders, 500 RPS off-peak and 4,000 RPS at lunchtime.", { rps: 500, peakMultiplier: 8 }],
    ["Tickets at 500 rps, spiking to 4,000 rps.", { rps: 500, peakMultiplier: 8 }],
    ["A photo site with 80 uploads per second and 1,000 views per second.", { rps: 1080, readPct: 92.6 }],
    ["Tickets at 500 rps with 4x peaks, 10 a month.", { rps: 500, peakMultiplier: 4, peaksPerMonth: 10 }],
  ])("%s", (text, want) => expect(values(text)).toMatchObject(want));
  it("does not take a budget for how often a peak comes, nor two like rates for a sum", () => {
    expect(values("Tickets at 500 rps with 4x peaks, $10 a month.")).not.toHaveProperty("peaksPerMonth");
    expect(values("Shop with 80 orders per second and 20 bookings per second.").readPct).toBeUndefined();
  });
  it("takes events that are written as mostly writes", () => expect(read("800 events per second written, kept for a year.").assumed.find((x) => x.field === "readPct")?.value).toBe(20));
  it("puts a queue where no message may be lost", () => {
    expect(chooseTemplate("Telemetry from trucks at 500 rps. We must not lose a report.")).toBe("queue");
    expect(chooseTemplate("A shop at 500 rps that must not lose customers.")).toBe("web");
  });
  it("quotes an amount without the sentence after it", () => expect(unreadQuantities("We pay $0. Real load is unknown.", []).map((i) => i.message).join()).not.toContain("Real load"));
});
