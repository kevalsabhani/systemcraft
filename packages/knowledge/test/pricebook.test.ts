import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parsePriceChart, BASE_PRICE_BOOK, getPrice, REGISTRY } from "../src/index";

const csv = readFileSync(resolve(__dirname, "../../../reference/aws-component-price-chart.csv"), "utf8");

describe("base price chart loader", () => {
  const book = parsePriceChart(csv);
  it("parses every row (71)", () => {
    expect(book.rows.length).toBe(71);
    for (const r of book.rows) {
      expect(r.id).toMatch(/^[a-z0-9.]+$/);
      expect(Number(r.price)).toBeGreaterThanOrEqual(0);
    }
  });
  it("checked-in JSON equals a fresh parse of the CSV", () => {
    expect(BASE_PRICE_BOOK).toEqual(book);
  });
  it("confirms D4: 730-hour month, 2,628,000 s", () => {
    expect(book.hoursPerMonth * 3600).toBe(book.secondsPerMonth);
    expect(book.rules.join(" ")).toMatch(/730 hours/);
    expect(book.rules.join(" ")).toMatch(/2,628,000/);
  });
  it("load-bearing tiers carry μ and base latency", () => {
    expect(getPrice("lb.small")).toMatchObject({ capacityRps: 1000, latencyMs: 1, price: "22.27" });
    expect(getPrice("compute.medium")).toMatchObject({ capacityRps: 500, latencyMs: 20, price: "72.08" });
    expect(getPrice("sql.large")).toMatchObject({ capacityRps: 3000, latencyMs: 5, price: "246.01" });
    expect(getPrice("cache.small")).toMatchObject({ capacityRps: 10000, latencyMs: 1 });
    expect(getPrice("broker.large")).toMatchObject({ capacityRps: 20000, latencyMs: 5 });
    expect(getPrice("function")).toMatchObject({ capacityRps: null, latencyMs: 30, price: "1.03" });
    expect(getPrice("queue")).toMatchObject({ capacityRps: null, latencyMs: null });
  });
  it("keeps caveats as provenance (D18f)", () => {
    expect(getPrice("nat.base")!.region).toMatch(/Ohio/);
    expect(getPrice("waf.acl")!.validUntil).toBe("2027-01-31");
  });
  it("every registry tier exists in the price book", () => {
    for (const t of REGISTRY) for (const tier of t.tiers) expect(getPrice(tier), `${t.id}:${tier}`).toBeTruthy();
  });
});

describe("official pricing links", () => {
  it("every AWS component type links to its pricing page", () => {
    const missing = REGISTRY.filter((t) => t.id !== "external_api" && !/^https:\/\/aws\.amazon\.com\/[a-z0-9/-]+\/pricing\//.test(t.referenceUrl ?? "")).map((t) => t.id);
    expect(missing).toEqual([]);
  });
});

describe("components the chart does not have", () => {
  it("never reuse the id of a chart row, and have a price and a link", async () => {
    const { priceRowUrl, EXTRA_COMPONENT_ROWS } = await import("../src/index");
    const chart = new Set(BASE_PRICE_BOOK.rows.map((r) => r.id));
    for (const r of EXTRA_COMPONENT_ROWS) {
      expect(chart.has(r.id), r.id).toBe(false);
      expect(Number(r.price), r.id).toBeGreaterThan(0);
      if (r.id !== "external") expect(priceRowUrl(r.id), r.id).toMatch(/^https:\/\/aws\.amazon\.com\//);
    }
  });
  it("every pricing rule names a price that exists", () => {
    for (const t of REGISTRY) for (const r of t.pricing) {
      if ("priceKey" in r && r.priceKey) expect(getPrice(r.priceKey), `${t.id}:${r.priceKey}`).toBeTruthy();
      if ("tierSuffix" in r && r.tierSuffix !== undefined) for (const tier of t.tiers) expect(getPrice(tier + r.tierSuffix), tier + r.tierSuffix).toBeTruthy();
    }
  });
});

describe("official pricing link for every price row", () => {
  it("every row of the base price chart maps to an AWS pricing page", async () => {
    const { priceRowUrl } = await import("../src/pricingUrls");
    const missing = BASE_PRICE_BOOK.rows.filter((r) => !/^https:\/\/aws\.amazon\.com\/[a-z0-9/-]+\/pricing\//.test(priceRowUrl(r.id) ?? "")).map((r) => r.id);
    expect(missing).toEqual([]);
  });
});
