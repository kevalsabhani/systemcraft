// Regenerates src/pricebook.base.json from reference/aws-component-price-chart.csv.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { parsePriceChart } from "../src/priceChart";

const here = dirname(fileURLToPath(import.meta.url));
const csv = readFileSync(resolve(here, "../../../reference/aws-component-price-chart.csv"), "utf8");
const book = parsePriceChart(csv);
writeFileSync(resolve(here, "../src/pricebook.base.json"), JSON.stringify(book, null, 2) + "\n");
console.log(`wrote ${book.rows.length} rows`);
