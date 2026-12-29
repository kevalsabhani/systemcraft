// When prices were checked and changed, and the change in what AWS bills for its firewall from 1 February 2027.
import { describe, expect, it } from "vitest";
import { AWS_CHECKED_ON, AWS_PRICE_ROWS, AWS_PRICES_VERSION, LINE_ITEM_HINTS, PRODUCTION_TYPES, REGISTRY, costBasis, costBasisText, getPrice, oldPrices, priceFor, pricingRules } from "@systemcraft/knowledge";
import type { Architecture } from "@systemcraft/shared";
import { computeRunHash, runEngine, sampleW1, size } from "../src";

const DAY = /^\d{4}-\d\d-\d\d$/;
const later = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);
const withFirewall = (o: Partial<Architecture> = {}): Architecture => {
  const a = sampleW1(), [first] = a.edges;
  a.profile = "production";
  a.nodes.push({ id: "waf1", type: "firewall", tier: { instanceSize: "waf.acl", replicas: 1 }, config: {} });
  a.edges.push({ ...first, id: undefined, from: first.from, to: "waf1", traffic: "both", ratio: 1 } as never);
  return { ...a, ...o };
};
const lines = (a: Architecture) => Object.fromEntries(runEngine(a).costLines.filter((l) => l.nodeId === "waf1").map((l) => [l.priceId, l.cost.value]));
const codes = (a: Architecture) => runEngine(a).issues.map((i) => i.code);

describe("prices of the production profile", () => {
  it("every price it can bill comes from AWS's list, with the day it was checked and the day it last changed", () => {
    const own = new Set(AWS_PRICE_ROWS.map((r) => r.id));
    // these are replaced there: a load balancer is billed by hours and use, and a CDN in volume bands
    const replaced = (id: string) => /^lb\./.test(id) || id === "cdn" || id === "external";
    const used = [...REGISTRY.flatMap((t) => [...t.tiers, ...[...t.pricing, ...(PRODUCTION_TYPES[t.id]?.repriced?.pricing ?? [])].flatMap((r) => [("priceKey" in r && r.priceKey) || "", ("bandKey" in r && r.bandKey) || ""])]), ...Object.keys(LINE_ITEM_HINTS)];
    const billed = [...new Set(used)].filter((id) => id && priceFor(id, "production") && !replaced(id));
    expect(billed.length).toBeGreaterThan(80);
    expect(billed.filter((id) => !own.has(id) && !/AWS Price List API/.test(priceFor(id, "production")!.source))).toEqual([]);
    for (const r of AWS_PRICE_ROWS) { expect(r.retrievedAt).toBe(AWS_CHECKED_ON); expect(r.since, r.id).toMatch(DAY); expect(Number(r.price)).toBeGreaterThan(0); }
    expect(AWS_PRICES_VERSION).toMatch(/^aws-us-east-1-\d{4}-\d\d-\d\d$/);
  });
  it("a row of the chart keeps its capacity and latency", () => {
    for (const r of AWS_PRICE_ROWS) { const c = getPrice(r.id); if (c) expect([r.id, r.capacityRps, r.latencyMs]).toEqual([r.id, c.capacityRps, c.latencyMs]); }
  });
  it("says when they are old: after 45 days, by the reader's date", () => {
    const b = costBasis("production");
    expect(oldPrices(b, later(b.checkedOn, 45))).toBeNull();
    expect(oldPrices(b, later(b.checkedOn, 46))).toContain("46 days ago");
    expect(costBasisText(b, later(b.checkedOn, 60))).toContain("last checked 60 days ago");
    expect(costBasisText(b)).not.toContain("days ago");
  });
});

describe("the firewall's new way of billing", () => {
  const before = withFirewall({ priceDate: "2027-01-31" }), after = withFirewall({ priceDate: "2027-02-01" });
  it("bills a list and its rules until 31 January 2027, and each protected resource from the next day", () => {
    const old = lines(before), next = lines(after);
    expect(old).toMatchObject({ "waf.acl": 5, "waf.rule": 5 }); expect(old["waf.resource"]).toBeUndefined();
    expect(next).toMatchObject({ "waf.resource": 7.3, "waf.request": old["waf.request"] }); expect(Object.keys(next).filter((k) => /acl|rule/.test(k))).toEqual([]);
    expect(runEngine(after).monthlyCost.value).toBeCloseTo(runEngine(before).monthlyCost.value! - 2.7, 2);
  });
  it("counts the resources the person enters", () => {
    after.nodes.find((n) => n.id === "waf1")!.config.units = { resources: 3 };
    expect(lines(after)["waf.resource"]).toBe(21.9);
  });
  it("tells of the change ahead, and only until it is there", () => {
    expect(codes(before)).toContain("PRICE_CHANGE_AHEAD"); expect(codes(after)).not.toContain("PRICE_CHANGE_AHEAD");
    expect(runEngine(before).issues.find((i) => i.code === "PRICE_CHANGE_AHEAD")!.message).toContain("from 1 February 2027 AWS charges $7.30 a month for each protected resource");
  });
  it("an extra cost AWS has ended is pointed out", () => {
    const lineItems = [{ priceId: "waf.acl", quantity: 2 }];
    expect(codes({ ...before, lineItems })).not.toContain("PRICE_ENDED"); expect(codes({ ...after, lineItems })).toContain("PRICE_ENDED");
  });
  it("standard and advanced keep the chart's prices whatever the day", () => {
    for (const profile of ["standard", "advanced"] as const) expect(lines({ ...after, profile, nodes: before.nodes })).toMatchObject({ "waf.acl": 5, "waf.rule": 5 });
    const waf = REGISTRY.find((t) => t.id === "firewall")!;
    expect(pricingRules(waf, "standard", "2030-01-01")).toBe(waf.pricing);
  });
  it("the Sizer counts the same bill, and the day is part of the run", () => {
    const s = size(after, { mode: "optimise" }); expect(s.result!.costLines.some((l) => l.priceId === "waf.resource")).toBe(true);
    expect(computeRunHash(before)).not.toBe(computeRunHash({ ...before, priceDate: "2027-02-01" }));
    expect(runEngine(withFirewall({ priceDate: "2027-02-31x" })).verdict).toBe("INVALID");
  });
});
