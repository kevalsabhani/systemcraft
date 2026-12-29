import bookJson from "./pricebook.base.json";
import type { PriceBook, PriceRow } from "./priceChart";
import { AWS_PRICE_ROWS, EXTRA_COMPONENT_ROWS } from "./production";

export * from "./priceChart";
export * from "./registry";
export * from "./capacityModel";
export * from "./production";
export * from "./azure";
export { AWS_REGIONS } from "./regions";
export * from "./reviewRules";
export * from "./schema";
export * from "./version";

export const BASE_PRICE_BOOK = bookJson as PriceBook;

const index = new Map<string, PriceRow>([...EXTRA_COMPONENT_ROWS, ...BASE_PRICE_BOOK.rows].map((r) => [r.id, r]));

export function getPrice(id: string): PriceRow | undefined {
  return index.get(id);
}

const awsIndex = new Map<string, PriceRow>(AWS_PRICE_ROWS.map((r) => [r.id, r]));

/** The price of a row under a profile: `production` reads AWS's own price first, the others only the chart. */
export function priceFor(id: string, profile: string): PriceRow | undefined {
  return (profile === "production" ? awsIndex.get(id) : undefined) ?? index.get(id);
}

export const PRICE_BOOKS: Record<string, PriceBook> = { [BASE_PRICE_BOOK.version]: BASE_PRICE_BOOK };
export * from "./pricingUrls";
