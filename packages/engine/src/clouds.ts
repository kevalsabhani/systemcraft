// What the same design would cost on another cloud: the quantities the engine worked out, at that cloud's prices for the
// nearest equivalent. It compares cost only. Speed, limits and discounts differ between clouds and are not modelled.
import { AWS_REGIONS, AZURE, priceFor } from "@systemcraft/knowledge";
import type { Architecture } from "@systemcraft/shared";
import { runEngine } from "./engine";
import { cents, Decimal } from "./util";

const sumCents = (xs: number[]) => cents(xs.reduce((s, x) => s.plus(x), new Decimal(0)));

export interface CloudLine { id: string; nodeId?: string; description: string; aws: number; /** null: no equivalent we can price */ azure: number | null; service?: string }
export interface CloudComparison {
  region: string; readOn: string; url: string; lines: CloudLine[];
  /** totals over the lines that have a price on both clouds */
  aws: number; azure: number;
  /** Azure against AWS, in whole percent; 0 when there is no AWS cost to compare with */
  differencePct: number;
  /** AWS cost of the lines without an equivalent; it is in neither total */
  notPriced: number;
  notes: string[];
}

/** Null when the design has errors. Always uses the production profile: the chart has no traffic, log or standby costs. */
export function compareAzure(arch: Architecture): CloudComparison | null {
  const r = runEngine({ ...arch, profile: "production" });
  if (r.verdict === "INVALID") return null;
  const notes = new Set<string>();
  const lines = r.costLines.map((l): CloudLine => {
    const aws = l.cost.value ?? 0, there = AZURE.rows[l.priceId], here = Number(priceFor(l.priceId, "production")!.price);
    const base = { id: l.id, nodeId: l.nodeId, description: l.description, aws };
    if (!there || !(here > 0)) return { ...base, azure: null };
    if (there.note && aws > 0) notes.add(there.note);
    // by ratio, so a line's own factors (part of the month, a discount) apply on both sides
    return { ...base, azure: cents((aws / here) * there.price), service: there.service };
  });
  if (arch.nodes.some((n) => (n.commitment ?? "on_demand") !== "on_demand")) notes.add("Your AWS discount is applied to Azure as well. Azure's own discounts differ.");
  const priced = lines.filter((l) => l.azure !== null);
  const aws = sumCents(priced.map((l) => l.aws)), azure = sumCents(priced.map((l) => l.azure!));
  return {
    region: AZURE.region, readOn: AZURE.readOn, url: AZURE.url, lines,
    aws, azure, differencePct: aws > 0 ? Math.round((azure / aws - 1) * 100) : 0, notPriced: sumCents(lines.filter((l) => l.azure === null).map((l) => l.aws)), notes: [...notes],
  };
}

export interface RegionCost {
  id: string; name: string;
  /** USD a month in this region; the parts without a price there are counted at their us-east-1 price */
  cost: number; differencePct: number;
  /** cost lines without a price for this region */
  notPriced: string[];
}
export interface RegionComparison { readOn: string; url: string; home: { id: string; name: string; cost: number }; regions: RegionCost[] }

/** The same design in other AWS regions, cheapest first. Cost only: distance to users and local limits are not modelled. */
export function compareRegions(arch: Architecture): RegionComparison | null {
  const r = runEngine({ ...arch, profile: "production" }, { skipReliability: true });
  if (r.verdict === "INVALID") return null;
  const here = sumCents(r.costLines.map((l) => l.cost.value ?? 0));
  return {
    readOn: AWS_REGIONS.readOn, url: AWS_REGIONS.url, home: { ...AWS_REGIONS.home, cost: here },
    regions: AWS_REGIONS.regions.map((g): RegionCost => {
      const notPriced: string[] = [];
      const cost = sumCents(r.costLines.map((l) => {
        const f = g.factor(l.priceId), c = l.cost.value ?? 0;
        if (f === null && c > 0) notPriced.push(l.description);
        return cents(c * (f ?? 1));
      }));
      return { id: g.id, name: g.name, cost, differencePct: here > 0 ? ((cost - here) / here) * 100 : 0, notPriced: [...new Set(notPriced)] };
    }).sort((a, b) => a.cost - b.cost || (a.id < b.id ? -1 : 1)),
  };
}
