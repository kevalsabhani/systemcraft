// Reads the production profile's prices again from the AWS Price List API, and those of the cloud comparison from the
// Azure Retail Prices API. Both are public and need no account.
//   npm run prices              show what changed; exit 1 when something did
//   npm run prices -- --write   write packages/knowledge/src/aws-prices.json and azure-prices.json, with today as the
//                               day they were checked. .github/workflows/prices.yml does this and opens a pull request
// Prices are part of the build, not loaded by the running app, so that the browser and the server always agree and a
// change is reviewed like any other. After a new version is deployed, the server works out saved designs again and
// shows what moved. The base price chart is never touched.
import { readFileSync, writeFileSync } from "node:fs";
import { BASE_PRICE_BOOK, PRICE_ENDS } from "../packages/knowledge/src/index";
import { HOME, ROWS, WORLD_ROWS, readRows } from "./aws-price-list";

const FILE = new URL("../packages/knowledge/src/aws-prices.json", import.meta.url);
/** since: the day we first read this price; it moves only when the price does */
interface Price { price: string; since: string }
const old = JSON.parse(readFileSync(FILE, "utf8")) as { region: string; checkedOn: string; prices: Record<string, Price> };
const today = new Date().toISOString().slice(0, 10);
const write = process.argv.includes("--write");

/** The chart prints its prices to the cent. A row of the chart keeps that until AWS's price no longer rounds to it, so that
 *  the two agree where AWS has changed nothing; every other price is exact. */
const inCents = new Set(BASE_PRICE_BOOK.rows.filter((r) => /^\d+\.\d\d$/.test(r.price)).map((r) => r.id));
const shown = (id: string, usd: number, was: string): string => {
  if (inCents.has(id) && /^\d+\.\d\d$/.test(was) && Math.abs(usd - Number(was)) <= 0.005 + 1e-9) return was;
  return /\.\d\d/.test(String(usd)) ? String(usd) : usd.toFixed(2);
};

const now = { ...(await readRows(ROWS, HOME)), ...(await readRows(WORLD_ROWS, null)) };
const ended = Object.keys(PRICE_ENDS).filter((id) => today >= PRICE_ENDS[id].on);
const missing = Object.keys(old.prices).filter((id) => !(id in now) && !ended.includes(id));
if (missing.length) throw new Error(`AWS no longer lists ${missing.join(", ")}. Find the new usage type (scripts/aws-price-list.ts) before trusting these prices.`);
const bad = Object.keys(old.prices).filter((id) => id in now && !(now[id] > 0));
if (bad.length) throw new Error(`AWS lists no price above 0 for ${bad.join(", ")}.`);
const prices: Record<string, Price> = {}, changed: string[] = [];
for (const [id, was] of Object.entries(old.prices)) {
  const price = id in now ? shown(id, now[id], was.price) : was.price, moved = Number(price) !== Number(was.price);
  if (moved) { changed.push(id); console.log(`${id}: $${was.price} → $${price} (${((Number(price) / Number(was.price) - 1) * 100).toFixed(1)}%)`); }
  prices[id] = moved ? { price, since: today } : was;
}
console.log(`${Object.keys(old.prices).length - ended.length} AWS prices read, ${changed.length} changed since the last check on ${old.checkedOn}.${ended.length ? ` No longer sold, so not read: ${ended.join(", ")}.` : ""}`);
if (write) {
  writeFileSync(FILE, `${JSON.stringify({ region: old.region, checkedOn: today, prices }, null, 2)}\n`);
  console.log(`Wrote aws-prices.json.${changed.length ? " Run the tests, and update figures in the docs that use the production profile." : ""}`);
}

// ---- Azure: our meter → Azure's meter id, the volume its price starts at, and how many of Azure's units one of ours is
const AZURE_FILE = new URL("../packages/knowledge/src/azure-prices.json", import.meta.url);
const METERS: Record<string, [string, number, number]> = {
  "container.vcpu_hour": ["db5587e2-8e05-44e6-9a36-717135049487", 0, 1], "container.gb_hour": ["3842ef03-27b8-401d-a6c9-798c98f7e44b", 0, 1],
  "function.gb_second": ["2a384075-01d7-4f66-a84a-0eed3ca58876", 400_000, 1], "function.million": ["4e5cd9e2-c20f-4d7f-acbe-58931b8b49ef", 100_000, 1e5],
  "api.million": ["18a9ca11-300f-419a-9cd4-e9d5224c28f1", 100, 100],
  "sql.b2s": ["199fa9e3-b570-5fce-93a1-bd0f0e3522d2", 0, 1], "sql.d2": ["71f7052a-b259-5928-b57b-d6fbbc1c8cd1", 0, 1], "sql.d4": ["8c4e36e6-b106-51c6-bea4-4c463a214168", 0, 1], "sql.storage": ["05116300-a5d3-5c8f-a80e-bc6bf8109556", 0, 1],
  "nosql.million_ru": ["f7aeda1d-30d1-5681-b35a-e2f35760a007", 0, 1], "nosql.storage": ["56f07b6a-c7d9-490f-a196-a7ee08e28712", 0, 1],
  "cache.b3": ["b098765e-30a3-598f-9095-fff8d0cbb1df", 0, 1], "cache.b5": ["a760530c-09cd-5f76-8f23-607094ee2ae1", 0, 1], "cache.b10": ["2e26bfa6-ace7-550f-8196-c53c2f57053a", 0, 1],
  "queue.million": ["5785ed63-8058-41c3-bf61-6cae06ce85d0", 0, 100], "pubsub.million": ["d207c4bb-d8a3-4f48-bc91-4b324a1399c2", 1, 10], "stream.unit_hour": ["62d94a65-9300-48a6-8c15-0e70fc41eb44", 0, 1],
  "blob.storage": ["da71cc90-624a-4006-8936-0718046ad8ab", 0, 1], "blob.read_million": ["f8f7b1ae-6f4c-41f4-bfd0-bd43bfacaf91", 0, 100], "blob.write_million": ["b25223ae-4304-47c3-afc1-521c8523189b", 0, 100],
  "gateway.hour": ["4062934b-a0aa-40df-a9fb-dcf8e4e7043e", 0, 1], "gateway.unit_hour": ["6e72c174-f258-4d94-899f-94beb69d135e", 0, 1], "logs.gb": ["e1e87d95-70e9-5f7b-b29d-f879cbdc3dc0", 0, 1],
  "stream.event_million": ["d0a685ee-f093-4c5c-ba76-3ec342a75de7", 0, 1], "workflow.thousand": ["155afecf-5804-4ca4-ae3d-2cff595ab8d4", 4000, 1000],
  "dns.zone": ["8f967c58-b144-4bd7-8882-8bf02767c839", 0, 1], "dns.million": ["d54686f0-77ff-43f3-9e7c-2099030d32a7", 0, 1],
  "nat.hour": ["ae30040a-67f5-485b-b0f4-a6ef50504d9c", 0, 1], "nat.gb": ["d32b6352-b66b-4c4c-8f21-60e94058e04d", 0, 1],
  "login.user": ["ab7e3c0d-0be1-5763-9c52-605db893f549", 50_000, 1], "email.thousand": ["91348e14-8d9f-561e-ba5e-06be5a2c7a89", 0, 1000],
  "zone.out_gb": ["4f2f3cd2-24b7-4978-844b-422434c646d9", 0, 1],
  "egress.1": ["9995d93a-7d35-4d3f-9c69-7a7fea447ef4", 100, 1], "egress.2": ["9995d93a-7d35-4d3f-9c69-7a7fea447ef4", 10_335, 1], "egress.3": ["9995d93a-7d35-4d3f-9c69-7a7fea447ef4", 51_295, 1], "egress.4": ["9995d93a-7d35-4d3f-9c69-7a7fea447ef4", 153_695, 1],
  "cdn.1": ["79b4d346-f8f7-55fe-8375-5943ea4e697c", 0, 1], "cdn.2": ["79b4d346-f8f7-55fe-8375-5943ea4e697c", 10_000, 1], "cdn.3": ["79b4d346-f8f7-55fe-8375-5943ea4e697c", 50_000, 1], "cdn.4": ["79b4d346-f8f7-55fe-8375-5943ea4e697c", 150_000, 1],
  "vm.b2pts": ["bed9b132-17ec-5db8-ac68-7eed68da3c35", 0, 1], "vm.b2pls": ["0752b79e-7f01-582f-a50e-d2128845aecf", 0, 1], "vm.b2ps": ["c8110fb6-231d-5844-9528-0c6df7d2a36f", 0, 1], "vm.b4ps": ["2697a836-0c07-5800-9a4a-41b7e292c905", 0, 1],
  "vm.b2ats": ["feb7f946-0bda-54c2-847f-8b60593cf6c8", 0, 1], "vm.b2als": ["99b2bb11-49bf-52b4-bcb7-d7c818cbb8c1", 0, 1], "vm.b2as": ["0e628888-8eea-5a94-a371-b33e6c716bb9", 0, 1], "vm.b4as": ["b96d36f3-9c85-5bbf-85d2-e14eafc69cbd", 0, 1],
  "vm.d2pls": ["a4e446f1-ef32-5211-bc4b-2f7801becd31", 0, 1], "vm.d2ps": ["f418a014-690a-521c-bd4a-f7c5d219accf", 0, 1], "vm.d4ps": ["e7cb932e-4e59-5658-9f71-f33ca09fbf6c", 0, 1], "vm.d8ps": ["06f670b5-c4aa-5e15-a36c-06f30db0af14", 0, 1],
  "vm.e2ps": ["c0647052-eaea-5846-84f6-f1609df38ac1", 0, 1], "vm.e4ps": ["c43c6fb1-ce27-5a3d-a667-9e2b4662a110", 0, 1], "vm.e8ps": ["db14953f-fcd0-50b8-bf6b-c3578acb9dfc", 0, 1],
};
interface AzureItem { meterId: string; tierMinimumUnits: number; retailPrice: number; currencyCode: string; type: string; armRegionName: string; skuName: string }
async function readAzure(ids: string[]): Promise<AzureItem[]> {
  const filter = `priceType eq 'Consumption' and (${ids.map((i) => `meterId eq '${i}'`).join(" or ")})`;
  const items: AzureItem[] = [];
  for (let url: string | null = `https://prices.azure.com/api/retail/prices?$filter=${encodeURIComponent(filter)}`; url;) {
    const res: Response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`Azure prices: HTTP ${res.status}`);
    const page = (await res.json()) as { Items: AzureItem[]; NextPageLink: string | null };
    items.push(...page.Items); url = page.NextPageLink;
  }
  return items;
}
const ids = [...new Set(Object.values(METERS).map(([id]) => id))];
const items = (await Promise.all(Array.from({ length: Math.ceil(ids.length / 10) }, (_, i) => readAzure(ids.slice(i * 10, i * 10 + 10))))).flat();
const azure: Record<string, string> = {};
for (const [key, [id, from, units]] of Object.entries(METERS)) {
  // a meter can be sold in several regions and under several product names, at one price where it matters here
  const sold = items.filter((i) => i.meterId === id && i.tierMinimumUnits === from && i.currencyCode === "USD" && i.type === "Consumption" && ["eastus", "Zone 1", "Global"].includes(i.armRegionName) && !/Spot|Low Priority/.test(i.skuName));
  const regional = sold.filter((i) => i.armRegionName !== "Global"), hits = regional.length ? regional : sold; // some services have one price for the world
  const prices = [...new Set(hits.map((i) => i.retailPrice))];
  if (prices.length !== 1 || !(prices[0] > 0)) throw new Error(`Azure ${key}: expected one price, got ${prices.join(", ") || "none"}. Find the meter again before trusting this price.`);
  azure[key] = String(Number((prices[0] * units).toPrecision(10)));
}
let before: { region: string; readOn: string; prices: Record<string, string> } = { region: "eastus", readOn: "never", prices: {} };
try { before = JSON.parse(readFileSync(AZURE_FILE, "utf8")); } catch { /* first run */ }
const moved = Object.keys(azure).filter((k) => Number(before.prices[k]) !== Number(azure[k]));
for (const k of moved) console.log(`Azure ${k}: $${before.prices[k] ?? "—"} → $${azure[k]}`);
console.log(`${Object.keys(azure).length} Azure prices read, ${moved.length} changed since ${before.readOn}.`);
if (write) {
  writeFileSync(AZURE_FILE, `${JSON.stringify({ region: "eastus", readOn: today, prices: azure }, null, 2)}\n`);
  console.log("Wrote azure-prices.json.");
}
if (!write && (changed.length || moved.length)) process.exitCode = 1;
