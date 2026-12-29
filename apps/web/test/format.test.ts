// People-facing text: tier ids are shown as the price chart's sizes, and engine change descriptions follow suit.
import { describe, it, expect } from "vitest";
import { humanTiers, tierLabel } from "../src/format";

describe("readable tiers", () => {
  it("shows a tier as its size from the price chart, not its id", () => {
    expect(tierLabel("compute_small")).toBe("Small · 1 vCPU, 2 GB");
    expect(tierLabel("compute.small")).toBe("Small · 1 vCPU, 2 GB");
    expect(tierLabel("lb.small")).toBe("Small (1 LCU)");
    expect(tierLabel("vm.t4g.micro")).toMatch(/^t4g\.micro: 2 vCPU/);
  });
  it("rewrites tier ids inside engine text and leaves other words alone", () => {
    expect(humanTiers("Change Bookings database to the sql_medium tier")).toBe("Change Bookings database to the Medium · 2 vCPU, 8 GB tier");
    expect(humanTiers("Swap q_a5bc91b9 to Message Broker")).toBe("Swap q_a5bc91b9 to Message Broker");
  });
});
