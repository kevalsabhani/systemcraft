// Loader for the base price chart: reference/aws-component-price-chart.csv
// is loaded as-is as price book `organizer-v1`. Pure: no fs, runs in browser and Node.

export interface PriceRow {
  id: string;
  component: string;
  size: string;
  /** decimal string exactly as in the chart, without "$" (decimal.js input) */
  price: string;
  per: string;
  /** "Capacity RPS (assumed)" = μ (saturation rate); null = not given (elastic / non-load) */
  capacityRps: number | null;
  /** "Latency ms (assumed)" = base latency; null = not given */
  latencyMs: number | null;
  source: string;
  retrievedAt: string;
  /** the day this price was first read; it moves only when the price does */
  since?: string;
  validUntil?: string;
  region?: string;
  caveat?: string;
}

export interface PriceBook {
  version: string;
  title: string;
  rules: string[];
  hoursPerMonth: number;
  secondsPerMonth: number;
  rows: PriceRow[];
}

/** Minimal RFC-4180 CSV line splitter (handles quoted fields with commas). */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

export const CHART_SOURCE = "Base price chart: reference/aws-component-price-chart.csv (\"Base prices for teams\")";

export function parsePriceChart(csv: string, retrievedAt = "2026-12-17"): PriceBook {
  const lines = csv.replace(/\r/g, "").split("\n");
  const headerIdx = lines.findIndex((l) => l.startsWith("ID,Component"));
  if (headerIdx < 0) throw new Error("price chart: header row 'ID,Component,…' not found");
  const rules = lines.slice(0, headerIdx).map((l) => splitCsvLine(l)[0]).filter((s) => s && s.trim());
  const rows: PriceRow[] = [];
  for (const line of lines.slice(headerIdx + 1)) {
    if (!line.trim()) continue;
    const [id, component, size, priceRaw, per, cap, lat] = splitCsvLine(line);
    if (!id) continue;
    const price = priceRaw.replace(/[$,\s]/g, "");
    if (!/^\d+(\.\d+)?$/.test(price)) throw new Error(`price chart: bad price '${priceRaw}' for ${id}`);
    const row: PriceRow = {
      id, component, size, price, per,
      capacityRps: cap && cap.trim() ? Number(cap) : null,
      latencyMs: lat && lat.trim() ? Number(lat) : null,
      source: CHART_SOURCE,
      retrievedAt,
    };
    const until = /until (\d{1,2}) (\w{3}) (\d{4})/.exec(size);
    if (until) {
      const months: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
      row.validUntil = `${until[3]}-${months[until[2]]}-${until[1].padStart(2, "0")}`;
      row.caveat = `Price valid only until ${row.validUntil}`;
    }
    if (/Ohio/.test(size)) { row.region = "us-east-2 (Ohio)"; row.caveat = "Priced for Ohio (us-east-2), not us-east-1"; }
    rows.push(row);
  }
  return { version: "organizer-v1", title: "Base prices for teams", rules, hoursPerMonth: 730, secondsPerMonth: 2_628_000, rows };
}
