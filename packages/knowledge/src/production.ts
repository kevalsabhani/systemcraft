// The `production` profile's data: AWS's own price for every row it uses, and the charges on a real AWS bill that the base
// price chart leaves out. The chart itself (pricebook.base.json) is never changed; `standard` and `advanced` never read
// this file.
//
// Prices: aws-prices.json, from the AWS Price List API (https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/…),
// on-demand. `npm run prices` reads them again. Free tiers are not subtracted: they are shared by the whole AWS account.
import AWS from "./aws-prices.json";
import CHART from "./pricebook.base.json";
import type { PriceRow } from "./priceChart";
import type { Assumption } from "./capacityModel";
import type { ComponentType, PricingRule } from "./registry";
import type { QuotaKey } from "@systemcraft/shared";

const PRICES = AWS.prices as Record<string, { price: string; since: string }>;
/** Named after the last day a price changed, so that checking them again without a change moves no result. */
export const AWS_PRICES_VERSION = `aws-${AWS.region}-${Object.values(PRICES).map((p) => p.since).sort().at(-1)}`;
/** the day all of them were last compared with AWS */
export const AWS_CHECKED_ON = AWS.checkedOn;

const row = (id: string, component: string, size: string, per: string): PriceRow =>
  ({ id, component, size, price: PRICES[id].price, per, capacityRps: null, latencyMs: null, source: `AWS Price List API, ${AWS.region}, same price since ${PRICES[id].since}`, retrievedAt: AWS.checkedOn, since: PRICES[id].since });

const NEW_ROWS: PriceRow[] = [
  // what the chart calls by another name
  row("sql.storage", "Relational DB storage", "gp3, Single-AZ", "GB-month"),
  row("nosql.read", "NoSQL DB", "Read request units", "million"),
  row("nosql.write", "NoSQL DB", "Write request units", "million"),
  row("objectstore", "Object storage", "S3 Standard", "GB-month"),
  // charges the chart does not have
  row("alb.hour", "Load balancer", "Application Load Balancer", "hour"),
  row("alb.lcu", "Load balancer", "Capacity unit (LCU)", "LCU-hour"),
  row("objectstore.read", "Object storage", "GET requests", "million"),
  row("objectstore.write", "Object storage", "PUT requests", "million"),
  row("cdn.request", "CDN", "HTTPS requests", "million"),
  row("logs.ingest", "Logs", "CloudWatch ingestion", "GB"),
  row("zone.transfer", "Data transfer", "Between Availability Zones, each billed side", "GB"),
  row("pooler", "Connection pooler", "RDS Proxy", "vCPU-hour"),
  row("sql.cpu_credit", "Relational DB", "T4g CPU credits", "vCPU-hour"),
  row("vm.t3.cpu_credit", "Virtual machine", "T3 CPU credits", "vCPU-hour"),
  row("vm.t4g.cpu_credit", "Virtual machine", "T4g CPU credits", "vCPU-hour"),
  row("egress.1", "Data sent out", "First 10 TB", "GB"),
  row("egress.2", "Data sent out", "Next 40 TB", "GB"),
  row("egress.3", "Data sent out", "Next 100 TB", "GB"),
  row("egress.4", "Data sent out", "Over 150 TB", "GB"),
  row("cdn.1", "CDN data out", "First 10 TB", "GB"),
  row("cdn.2", "CDN data out", "Next 40 TB", "GB"),
  row("cdn.3", "CDN data out", "Next 100 TB", "GB"),
  row("cdn.4", "CDN data out", "Over 150 TB", "GB"),
  row("workflow", "Workflow orchestrator", "Standard", "1,000 steps"),
  row("nat.data", "NAT gateway", "Data processed", "GB"),
  row("auth", "Login and identity", "Essentials, after 10k free users", "monthly active user"),
  row("warehouse", "Data warehouse", "Serverless", "RPU-hour"),
  row("function.gb_second", "Serverless function", "Run time beyond 100 ms, 512 MB", "GB-second"),
  row("stream.put", "Data stream", "Records, 25 KB each", "million"),
  // announced, and not in the price list before its first day: https://aws.amazon.com/about-aws/whats-new/2026/11/aws-waf-introduces-simplified-pricing/
  { id: "waf.resource", component: "Firewall (WAF)", size: "Protected resource, from 1 Feb 2027", price: "7.30", per: "resource-month", capacityRps: null, latencyMs: null, source: "AWS WAF pricing page: $0.01 an hour from 1 February 2027", retrievedAt: AWS.checkedOn, since: "2027-02-01" },
];

/** AWS's price for every row `production` uses: the chart's own rows, and the charges it does not have. The chart's load
 *  balancer sizes and its single CDN price are missing: `production` bills hours, use and volume bands apart. */
export const AWS_PRICE_ROWS: PriceRow[] = [
  ...CHART.rows.filter((r) => r.id in PRICES && !NEW_ROWS.some((n) => n.id === r.id)).map((r): PriceRow => ({
    id: r.id, component: r.component, size: r.size.replace(" (Ohio)", ""), price: PRICES[r.id].price, per: r.per, capacityRps: r.capacityRps, latencyMs: r.latencyMs,
    source: `AWS Price List API, ${AWS.region}, same price since ${PRICES[r.id].since}`, retrievedAt: AWS.checkedOn, since: PRICES[r.id].since,
  })),
  // a row of the chart keeps its capacity and latency
  ...NEW_ROWS.map((n): PriceRow => { const c = CHART.rows.find((r) => r.id === n.id); return c ? { ...n, capacityRps: c.capacityRps, latencyMs: c.latencyMs } : n; }),
];

/** Rows of components the base price chart does not have. Every profile reads them, as there is no chart price to use. */
export const EXTRA_COMPONENT_ROWS: PriceRow[] = [
  row("events", "Event bus", "Custom events", "million events"),
  row("docdb.medium", "Document DB", "db.t4g.medium: 2 vCPU, 4 GB", "instance-month"),
  row("docdb.large", "Document DB", "db.r6g.large: 2 vCPU, 16 GB", "instance-month"),
  row("docdb.xlarge", "Document DB", "db.r6g.xlarge: 4 vCPU, 32 GB", "instance-month"),
  row("docdb.storage", "Document DB", "Storage", "GB-month"),
  row("docdb.cpu_credit", "Document DB", "T4g CPU credits", "vCPU-hour"),
  row("docdb.io", "Document DB", "Disk operations", "million"),
  row("files", "Shared file system", "Standard storage", "GB-month"),
  row("files.read", "Shared file system", "Data read", "GB"),
  row("files.write", "Shared file system", "Data written", "GB"),
  row("vectors.ocu", "Vector store", "Compute unit (OCU)", "unit-month"),
  row("vectors.storage", "Vector store", "Storage", "GB-month"),
  row("warehouse.storage", "Data warehouse", "Storage", "GB-month"),
  row("model.micro", "AI model", "Nova Micro", "million input tokens"),
  row("model.micro.out", "AI model", "Nova Micro", "million output tokens"),
  row("model.lite", "AI model", "Nova Lite", "million input tokens"),
  row("model.lite.out", "AI model", "Nova Lite", "million output tokens"),
  row("model.pro", "AI model", "Nova Pro", "million input tokens"),
  row("model.pro.out", "AI model", "Nova Pro", "million output tokens"),
  // not an AWS price: one dollar, so that a fee the person enters is quantity × price like any other line
  { id: "external", component: "External service", size: "Third party", price: "1", per: "dollar", capacityRps: null, latencyMs: null, source: "The fee you enter", retrievedAt: AWS.checkedOn },
];

/** Volume bands: each price applies from `fromGb` up to the next band. */
export interface Band { priceKey: string; fromGb: number }
const BANDS_FROM = [0, 10_240, 51_200, 153_600];
export const EGRESS_BANDS: Band[] = BANDS_FROM.map((fromGb, i) => ({ priceKey: `egress.${i + 1}`, fromGb }));
/** AWS has cheaper bands above 500 TB; they are left out, so a CDN at that volume is overstated. */
export const CDN_BANDS: Band[] = BANDS_FROM.map((fromGb, i) => ({ priceKey: `cdn.${i + 1}`, fromGb }));

export const PRODUCTION = {
  logKbPerRequest: { value: 0.5, source: "Assumption: one log line per request per service, the size of AWS's example load-balancer log entry (~480 bytes) plus CloudWatch's 26 bytes per event", url: "https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-access-logs.html" } as Assumption,
  zones: { value: 2, source: "Assumption: replicas are spread over two zones unless a component says otherwise" } as Assumption,
  crossZoneShare: { value: 0.5, source: "Assumption: components spread over two zones and calls not kept in one zone, so half the calls cross" } as Assumption,
  /** default target utilisation: measured latency climbs steeply above about 75% load (docs/RELIABILITY.md §3) */
  targetUtilisation: { value: 0.7, source: "Headroom below the load where a measured database slowed down sharply" } as Assumption,
  kneePct: { value: 75, source: "docs/RELIABILITY.md §3: at 80–95% load a measured database was 9–81 times slower than the formula" } as Assumption,
  dbConnections: { value: 10, source: "Assumption: each replica keeps a pool of 10 database connections" } as Assumption,
  requestsPerConnection: { value: 10, source: "Assumption: clients reuse a connection for about 10 requests" } as Assumption,
  lcu: {
    gbPerHour: { value: 1, source: "AWS: 1 LCU = 1 GB an hour processed", url: "https://aws.amazon.com/elasticloadbalancing/pricing/" } as Assumption,
    newConnectionsPerSecond: { value: 25, source: "AWS: 1 LCU = 25 new connections a second", url: "https://aws.amazon.com/elasticloadbalancing/pricing/" } as Assumption,
  },
};

const FARGATE_COMMIT = {
  ri_1y: { value: 0.8, source: "Compute Savings Plan, 1 year, nothing upfront: 20% off Fargate", url: "https://aws.amazon.com/savingsplans/compute-pricing/" },
  sp_3y: { value: 0.55, source: "Compute Savings Plan, 3 years, nothing upfront: 45% off Fargate", url: "https://aws.amazon.com/savingsplans/compute-pricing/" },
  spot: { value: 0.31, source: "Fargate Spot, price read 2026-12-23: 69% off. It changes, and tasks can be stopped with two minutes' notice", url: "https://aws.amazon.com/fargate/pricing/" },
};
const NO_SPOT = { value: 1, source: "AWS does not sell this service as Spot" };
const RDS_COMMIT = {
  ri_1y: { value: 0.772, source: "Reserved instance, 1 year, nothing upfront: 23% off db.m7g, 28% off db.t4g", url: "https://aws.amazon.com/rds/postgresql/pricing/" },
  sp_3y: { value: 0.55, source: "Reserved instance, 3 years, part paid upfront: about 45% off db.m7g", url: "https://aws.amazon.com/rds/postgresql/pricing/" }, spot: NO_SPOT,
};
const CACHE_COMMIT = {
  ri_1y: { value: 0.68, source: "Reserved node, 1 year, nothing upfront: 32% off", url: "https://aws.amazon.com/elasticache/pricing/" },
  sp_3y: { value: 0.52, source: "Reserved node, 3 years, nothing upfront: 48% off", url: "https://aws.amazon.com/elasticache/pricing/" }, spot: NO_SPOT,
};

export interface ProductionType {
  /** from this day AWS bills the part in another way; until then the registry's pricing holds */
  repriced?: { from: string; url: string; note: string; pricing: PricingRule[] };
  /** its capacity can follow from the CPU time a request takes (config.work) */
  work?: "cpu" | "database";
  /** price factors of the ways to pay, where AWS's own prices were read; the others use the general assumptions */
  commitment?: Record<string, Assumption>;
  /** price on ARM processors against the one used here */
  armFactor?: number;
  /** reached from a private network for free through a gateway endpoint, without a NAT gateway */
  gatewayEndpoint?: true;
  /** a part whose busiest CPU stays under this percentage is idle */
  idleCpuPct?: number;
  /** writes a log line for every request it handles */
  logs?: true;
  /** billed by the hour and by measured use, not by the chart's tier */
  metered?: "lcu";
  /** KB in one billed request: a larger payload counts as several */
  billingKb?: number;
  /** billed for the time it runs: the price per million holds the first includedMs at memoryGb */
  billedDuration?: { includedMs: number; memoryGb: number; priceKey: string };
  /** request charges the chart leaves out */
  requests?: { component: string; of: "all" | "read" | "write"; priceKey: string }[];
  /** gb_out is billed in these bands instead of the chart's single price */
  egressBands?: Band[];
  /** a second copy in another zone, on unless multiAZ is false. "primary": a standby of the primary, storage included,
   *  whatever the read replicas. "replica": a second node, only when there is a single one. */
  standby?: "primary" | "replica";
  /** where traffic between zones is billed. "instance": the part's own traffic is charged. "managed": the part is in one
   *  zone but AWS charges only the caller. Unset: a regional service, no charge. */
  zonal?: "instance" | "managed";
  /** the chart's tiers are billing steps, not a capacity: AWS scales it, so it has no capacity limit */
  unlimited?: true;
  /** the account quota its peak load counts against */
  quota?: "api_requests" | "function_concurrency" | "table_units";
  /** largest payload it accepts, in KB of 1,000 bytes */
  payload?: { maxKb: number; url: string };
  /** replaces the chart's or the assumed latency */
  latency?: Assumption;
  /** opens database connections: a pool per replica, or one per request in progress */
  connects?: "pool" | "per_request";
  /** refuses connections above a number set by its memory */
  acceptsConnections?: true;
}

/** Default account quotas, us-east-1, read 2026-12-23. AWS raises each on request. */
export const QUOTAS: Record<QuotaKey, { limit: number; label: string; unit: string; url: string }> = {
  api_requests: { limit: 10_000, label: "API requests a second", unit: "rps", url: "https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html" },
  function_concurrency: { limit: 1_000, label: "Functions running at once", unit: "count", url: "https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html" },
  table_read_units: { limit: 40_000, label: "Table read units a second", unit: "count", url: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html" },
  table_write_units: { limit: 40_000, label: "Table write units a second", unit: "count", url: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html" },
};

export const AWS_LIMITS = {
  /** each running function counts for at most this many requests a second against the concurrency quota */
  requestsPerFunction: 10,
  /** one partition key, and a new on-demand table before it has seen a higher peak */
  partition: { read: 3_000, write: 1_000, url: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html" },
  newTable: { read: 12_000, write: 4_000, url: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html" },
  /** PostgreSQL default max_connections = LEAST(memory in bytes ÷ 9,531,392, 5,000) */
  connections: { bytesEach: 9_531_392, max: 5_000, url: "https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_Limits.html" },
  networkUrl: "https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/CacheNodes.SupportedTypes.html",
};

/**
 * CPU time of one database operation, for designs that say what a request does. From a published sysbench run on RDS
 * (db.m7g.xlarge, 4 vCPU: about 1,600 transactions a second of 14 reads and 4 writes), split between reads and writes by
 * the ratio of 10 measured on Postgres 16 in docs/RELIABILITY.md §2. Data that does not fit in memory costs more.
 * 4 vCPU × 1,000 ms ÷ (1,600 × (14 + 4 × 10)) = 0.0463 ms a read.
 */
export const WORK = {
  readMs: { value: 0.0463, source: "docs/RELIABILITY.md §2: published sysbench on db.m7g.xlarge, with the measured write to read ratio" } as Assumption,
  writeMs: { value: 0.463, source: "docs/RELIABILITY.md §2: a simple write transaction took 10 times the CPU of an indexed read" } as Assumption,
};
/** vCPUs of a tier, from its size in the price list. */
export function vcpusOf(size: string): number | null { const m = /(\d+(?:\.\d+)?) vCPU/.exec(size); return m ? Number(m[1]) : null; }

/** Hardware behind the chart's tiers. baselineGbps is what a node sustains; short bursts go higher. */
export const TIER_SPECS: Record<string, { baselineGbps: number; vcpu: number; memoryGiB?: number; url?: string }> = {
  "sql.small": { baselineGbps: 0.256, vcpu: 2, memoryGiB: 4 },
  "sql.medium": { baselineGbps: 0.937, vcpu: 2, memoryGiB: 8 },
  "sql.large": { baselineGbps: 1.876, vcpu: 4, memoryGiB: 16 },
  "cache.small": { baselineGbps: 0.256, vcpu: 2 },
  "cache.medium": { baselineGbps: 0.937, vcpu: 2 },
  "cache.large": { baselineGbps: 1.876, vcpu: 4 },
  // one shard takes in 1 MB a second
  "stream": { baselineGbps: 0.008, vcpu: 0, url: "https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html" },
};

export const PRODUCTION_TYPES: Record<string, ProductionType> = {
  // billing units: https://aws.amazon.com/api-gateway/pricing/, https://aws.amazon.com/sns/pricing/ and
  // https://aws.amazon.com/eventbridge/pricing/, read 2026-12-23
  api_gateway: { quota: "api_requests", billingKb: 512, payload: { maxKb: 10_000, url: "https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html" } },
  websocket: { quota: "api_requests", billingKb: 32 },
  load_balancer: { metered: "lcu", unlimited: true },
  compute: { work: "cpu", commitment: FARGATE_COMMIT, armFactor: 0.8, idleCpuPct: 1, logs: true, zonal: "instance", connects: "pool" },
  serverless: { logs: true, billedDuration: { includedMs: 100, memoryGb: 0.5, priceKey: "function.gb_second" }, connects: "per_request", quota: "function_concurrency", payload: { maxKb: 6_000, url: "https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html" } },
  virtual_machine: { work: "cpu", idleCpuPct: 5, logs: true, zonal: "instance", connects: "pool" },
  worker: { commitment: FARGATE_COMMIT, armFactor: 0.8, idleCpuPct: 1, logs: true, zonal: "instance", connects: "pool" },
  relational_db: { work: "database", commitment: RDS_COMMIT, idleCpuPct: 1, standby: "primary", zonal: "managed", acceptsConnections: true },
  nosql_db: { gatewayEndpoint: true, quota: "table_units", payload: { maxKb: 400, url: "https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html" } },
  message_queue: { latency: { value: 20, source: "AWS: a call to the queue typically takes tens of milliseconds or more; 20 ms assumed", url: "https://aws.amazon.com/sqs/faqs/" }, payload: { maxKb: 1_048, url: "https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html" } },
  pubsub: { billingKb: 64, payload: { maxKb: 1_048, url: "https://docs.aws.amazon.com/general/latest/gr/sns.html" } },
  memory_cache: { commitment: CACHE_COMMIT, idleCpuPct: 1, standby: "replica", zonal: "managed" },
  message_broker: { standby: "replica", zonal: "managed" },
  search: { standby: "replica", zonal: "managed" },
  document_db: { work: "cpu", standby: "replica", zonal: "managed" },
  data_stream: { billingKb: 25, requests: [{ component: "records", of: "write", priceKey: "stream.put" }], payload: { maxKb: 10_000, url: "https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html" } },
  event_bus: { billingKb: 64, payload: { maxKb: 1_000, url: "https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-putevents.html" } },
  object_storage: { gatewayEndpoint: true, requests: [{ component: "reads", of: "read", priceKey: "objectstore.read" }, { component: "writes", of: "write", priceKey: "objectstore.write" }] },
  cdn: { egressBands: CDN_BANDS, requests: [{ component: "requests", of: "all", priceKey: "cdn.request" }] },
  firewall: {
    repriced: {
      from: "2027-02-01", url: "https://aws.amazon.com/waf/pricing/",
      note: "AWS charges $7.30 a month for each protected resource, and nothing for access lists and rules",
      pricing: [
        { component: "protected", driver: "monthly_units", priceKey: "waf.resource", unit: "resource-months", setting: { key: "resources", label: "Protected resources", default: 1 } },
        { component: "requests", driver: "requests", priceKey: "waf.request" },
      ],
    },
  },
};

/** Prices of the chart that AWS has said it will end: the first day without them, and what to add instead. */
export const PRICE_ENDS: Record<string, { on: string; instead: string }> = {
  "waf.acl": { on: "2027-02-01", instead: "waf.resource" }, "waf.rule": { on: "2027-02-01", instead: "waf.resource" },
};

/** What a part is billed for on a day: AWS sometimes changes what it charges for, not only the price. */
export function pricingRules(type: ComponentType, profile: string, priceDate: string = AWS_CHECKED_ON): PricingRule[] {
  const next = profile === "production" ? PRODUCTION_TYPES[type.id]?.repriced : undefined;
  return next && priceDate >= next.from ? next.pricing : type.pricing;
}

/** Burstable tiers: CPU use above the baseline is billed per vCPU-hour. Cache and broker T-class nodes have no such
 *  charge in the price list. https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-credits-baseline-concepts.html */
export const BURSTABLE: Record<string, { vcpu: number; baseline: number; priceKey: string }> = {
  "sql.small": { vcpu: 2, baseline: 0.2, priceKey: "sql.cpu_credit" },
  "docdb.medium": { vcpu: 2, baseline: 0.2, priceKey: "docdb.cpu_credit" },
  ...Object.fromEntries((["t3", "t4g"] as const).flatMap((f) =>
    ([["micro", 2, 0.1], ["small", 2, 0.2], ["medium", 2, 0.2], ["large", 2, 0.3], ["xlarge", 4, 0.4]] as const)
      .map(([size, vcpu, baseline]) => [`vm.${f}.${size}`, { vcpu, baseline, priceKey: `vm.${f}.cpu_credit` }]))),
};

/** What a `production` total still leaves out. */
export const PRODUCTION_EXCLUDES = "log storage, data through NAT gateways and interface endpoints, public IP addresses, backups beyond the free allowance, disks on virtual machines, support plans, taxes, and the free tier";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-12-23" → "23 December 2026" */
export const plainDate = (iso: string): string => { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

export interface CostBasis { title: string; /** when the prices were last compared with their source, in ISO form */ checkedOn: string; prices: string; included: string; excluded: string }

/** What stands beside every cost: that it is an estimate, whose prices it uses and from when, and what it leaves out. */
export function costBasis(profile: string | undefined, transferOut?: boolean): CostBasis {
  const production = profile === "production", sent = transferOut ?? production, checkedOn = production ? AWS.checkedOn : CHART.rows[0].retrievedAt;
  return {
    title: "Estimate, not a quote", checkedOn,
    prices: `AWS on-demand list prices, checked ${plainDate(checkedOn)}.`,
    included: production ? `Included: the components, storage, requests, ${sent ? "data sent to the internet, " : ""}traffic between zones, log ingestion and standby replicas.` : `Included: the components, storage and requests${sent ? ", and data sent to the internet" : ""}, at the price chart's rates.`,
    excluded: production ? `Not included: ${sent ? "" : "data sent to the internet (switched off under Traffic), "}${PRODUCTION_EXCLUDES}.`
      : `Not included: ${sent ? "" : "data sent to the internet (switch it on under Traffic), "}logs, standby replicas, traffic between zones, load-balancer use by bytes, taxes and support plans. A real bill is usually higher; the Real AWS charges profile adds most of these.`,
  };
}
/** Prices older than this may no longer be AWS's. The scheduled check runs twice a month. */
export const PRICES_OLD_AFTER_DAYS = 45;
/** What to say when the prices were last checked too long ago, or null. `today` is a day in ISO form: this package has no clock. */
export function oldPrices(b: CostBasis, today: string): string | null {
  const days = Math.floor((Date.parse(today) - Date.parse(b.checkedOn)) / 86_400_000);
  return days > PRICES_OLD_AFTER_DAYS ? `These prices were last checked ${days} days ago, so AWS may charge something else now.` : null;
}
/** One paragraph for a report. With `today`, it also says when the prices are old. */
export const costBasisText = (b: CostBasis, today?: string): string => [`${b.title}. ${b.prices} ${b.included} ${b.excluded}`, today && oldPrices(b, today)].filter(Boolean).join(" ");
