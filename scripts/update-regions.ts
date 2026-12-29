// Reads what each row of the price book costs in other AWS regions, from the public AWS Price List API.
//   npm run prices:regions              show what changed; exit 1 when something did
//   npm run prices:regions -- --write   write packages/knowledge/src/aws-regions.json, with today as the day it was read
// The same query is read for us-east-1 first and must give our own price there. That proves each row asks for the
// right thing before its figure for another region is trusted. The EC2 files are about 200 MB each and are streamed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PRICE_ENDS, priceFor } from "../packages/knowledge/src/index";
import { HOME, ROWS as ALL, readRows } from "./aws-price-list";

const FILE = new URL("../packages/knowledge/src/aws-regions.json", import.meta.url);
const REGIONS: Record<string, string> = { "us-east-2": "Ohio", "us-west-2": "Oregon", "eu-west-1": "Ireland", "eu-central-1": "Frankfurt", "ap-south-1": "Mumbai", "ap-southeast-1": "Singapore" };
const ROWS = Object.fromEntries(Object.entries(ALL).filter(([id]) => !(new Date().toISOString().slice(0, 10) >= PRICE_ENDS[id]?.on)));
/** six digits: these are used only as ratios between regions */
const readRegion = async (region: string) => Object.fromEntries(Object.entries(await readRows(ROWS, region)).map(([id, p]) => [id, Number(p.toPrecision(6))]));

const here = await readRegion(HOME);
const wrong = Object.keys(ROWS).flatMap((id) => { const ours = Number(priceFor(id, "production")?.price); return !(id in here) ? [`${id}: not found`] : Math.abs(here[id] - ours) > Math.max(0.02 * ours, 0.0051) ? [`${id}: AWS has ${here[id]}, we have ${ours}`] : []; });
if (wrong.length) throw new Error(`These rows do not give our own price in ${HOME}, so they ask for the wrong thing or a price has changed (see npm run prices):\n${wrong.join("\n")}`);
console.log(`${Object.keys(ROWS).length} rows give our own prices in ${HOME}.`);

type Book = { readOn: string; home: Record<string, number>; regions: Record<string, { name: string; prices: Record<string, number> }> };
const old: Book = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : { readOn: "never", home: {}, regions: {} };
const regions: Book["regions"] = {};
let changed = Object.keys(here).filter((r) => here[r] !== old.home[r]).length;
// two at a time: each region is a 200 MB read
const todo = Object.entries(REGIONS);
await Promise.all([0, 1].map(async () => {
  for (let next = todo.shift(); next; next = todo.shift()) {
    const [id, name] = next, prices = await readRegion(id), gone = Object.keys(ROWS).filter((r) => !(r in prices)), was = old.regions[id]?.prices ?? {};
    const moved = [...new Set([...Object.keys(prices), ...Object.keys(was)])].filter((r) => prices[r] !== was[r]);
    changed += moved.length; regions[id] = { name, prices };
    console.log(`${id} (${name}): ${Object.keys(prices).length} prices, ${moved.length} changed${gone.length ? `; not sold there: ${gone.join(", ")}` : ""}`);
  }
}));
if (process.argv.includes("--write")) {
  const sorted = Object.fromEntries(Object.keys(REGIONS).map((id) => [id, regions[id]]));
  writeFileSync(FILE, `${JSON.stringify({ readOn: new Date().toISOString().slice(0, 10), home: here, regions: sorted }, null, 1)}\n`);
  console.log("Wrote aws-regions.json.");
} else if (changed) process.exitCode = 1;
