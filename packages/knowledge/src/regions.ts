// What each row of the price book costs in other AWS regions, for the region comparison. Prices: aws-regions.json, from
// the AWS Price List API; `npm run prices:regions` reads them again. The engine's own figures are for us-east-1.
import JSON_ from "./aws-regions.json";

const HOME = JSON_.home as Record<string, number>;
/** charged by where the visitors are, or the same everywhere */
const GLOBAL = /^(cdn|dns)(\.|$)|^external$/;

export const AWS_REGIONS = {
  readOn: JSON_.readOn, home: { id: "us-east-1", name: "N. Virginia" }, url: "https://aws.amazon.com/pricing/",
  regions: Object.entries(JSON_.regions as Record<string, { name: string; prices: Record<string, number> }>).map(([id, r]) => ({
    id, name: r.name,
    /** this region's price as a multiple of the one in us-east-1; null when it was not read */
    factor: (priceId: string): number | null => (GLOBAL.test(priceId) ? 1 : HOME[priceId] > 0 && r.prices[priceId] !== undefined ? r.prices[priceId] / HOME[priceId] : null),
  })),
};
