// Component registry: every component type is data, not a branch in code.
// The engine reads trait, latencyLaw, replicasAdd, scalesOnDemand, maxReplicas, tiers, pricing and the optional
// flags (managedRedundancy, insertAs, advancedUnits), and contains no code that names a component type; the test
// packages/engine/test/no-type-ids.test.ts enforces it. A type that reuses an existing trait is added as data.

export type Role = "entry" | "gateway" | "compute" | "datastore" | "cache" | "queue" | "consumer" | "realtime" | "security" | "external";
/** How a node passes load on (F-LOAD-02). */
export type Trait = "pass_through" | "read_absorber" | "buffer" | "sink";
/** queueing: B / (1 − u); flat_until_limit: B until saturated (F-LAT-01/02). */
export type LatencyLaw = "queueing" | "flat_until_limit";
/** Where a tier's capacity comes from. */
export type CapacityKind =
  | "chart_tier" // "Capacity RPS (assumed)" column of the base price chart
  | "elastic"    // blank capacity cell = no capacity limit
  | "user"       // not in the chart; user-entered capacityRpsPerReplica (no limit until set)
  | "consumer";  // worker: user-entered consumerRatePerReplica (no limit until set)

/** One cost component of a node. */
export type PricingRule =
  | { component: string; driver: "replica_months"; priceByTier: true }
  | { component: string; driver: "primary_months"; priceByTier: true }
  | { component: string; driver: "read_replica_months"; priceKey: string }
  | {
      component: string; driver: "requests" | "read_requests" | "write_requests"; priceKey: string; bandKey?: string; bandFromMillions?: number;
      /** advanced profile only: billing units per request. sqs_chunks: 3 API calls × 64 KB chunks of the payload;
       *  read_units / write_units: DynamoDB read (4 KB) / write (1 KB) units of the payload */
      advancedUnits?: "sqs_chunks" | "read_units" | "write_units";
    }
  /** shared: the copies use one store, so it is billed once */
  | { component: string; driver: "gb_stored"; priceKey: string; shared?: true }
  | { component: string; driver: "gb_out"; priceKey: string }
  /** requests × a quantity each one uses (config.units[setting.key]) ÷ per × price. tierSuffix: the price is the tier's id + this */
  | { component: string; driver: "units_per_request"; priceKey?: string; tierSuffix?: string; per: number; unit: string; setting: UnitSetting }
  /** a quantity billed each month whatever the traffic (config.units[setting.key]) × price */
  | { component: string; driver: "monthly_units"; priceKey: string; unit: string; setting: UnitSetting }
  /** GB carried by the requests × price */
  | { component: string; driver: "gb_moved"; of: "all" | "read" | "write"; priceKey: string };

/** A billed quantity the person sets on the part; the default is an assumption, shown as one. */
export interface UnitSetting { key: string; label: string; default: number }

export interface Attributes {
  consistency: "strong" | "eventual" | "configurable" | "not_applicable";
  ops_effort: "low" | "medium" | "high";
  cold_start: "none" | "possible";
  schema_rigidity: "rigid" | "flexible" | "not_applicable";
  vendor_lock_in: "low" | "medium" | "high";
}

export interface ComponentType {
  id: string;
  label: string;
  example: string;
  idPrefix: string;
  role: Role;
  trait: Trait;
  latencyLaw: LatencyLaw;
  capacity: CapacityKind;
  /** capacity "user": what one replica serves when the person has not set it, where the provider documents a figure */
  documentedCapacity?: { value: number; source: string; url: string };
  /** price-book ids usable as tiers, smallest → largest */
  tiers: string[];
  defaultTier: string;
  /** the tiers are different products, not sizes of one: sizing keeps the one that was chosen */
  fixedTier?: true;
  maxReplicas: number;
  replicasAdd: { read: boolean; write: boolean };
  /** replicas can be added just for a peak (during_peak billing, F-COST-02) */
  scalesOnDemand: boolean;
  bypassable: boolean;
  /** a fixed read-replica size that differs from the primary (relational DB) */
  replica?: { capacityFrom: string; priceKey: string };
  /** latency when the chart gives none (documented assumption) */
  assumedLatencyMs?: number;
  assumedLatencySource?: string;
  settings: { hitRatio?: number; storageGb?: number };
  pricing: PricingRule[];
  attributes: Attributes;
  swapTargets: string[];
  /** Extras: reliability estimate and advanced-profile service variability */
  stateful: boolean;
  availability: number;
  availabilitySource: string;
  availabilityUrl: string;
  cs2: number;
  memoryGB?: Record<string, number>;
  referenceUrl?: string;
  /** true for the ten types of the base price chart; false for the others */
  core: boolean;
  /** the provider keeps it redundant across zones (a managed load balancer): like an elastic service, it is not a
   *  single point of failure and the lose-one-replica test skips it */
  managedRedundancy?: boolean;
  /** the type that the insert_cache / insert_queue changes add (one type each) */
  insertAs?: "cache" | "queue";
}

const EC2_SLA = { availabilitySource: "AWS Compute SLA, instance-level 99.5% (per-instance estimate)", availabilityUrl: "https://aws.amazon.com/compute/sla/" };
const INSTANCES: PricingRule = { component: "instances", driver: "replica_months", priceByTier: true };

export const REGISTRY: ComponentType[] = [
  {
    id: "api_gateway", label: "API Gateway", example: "Amazon API Gateway (HTTP API)", idPrefix: "gw", role: "gateway", core: true,
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["apigw.tier1"], defaultTier: "apigw.tier1",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: true, settings: {},
    pricing: [{ component: "requests", driver: "requests", priceKey: "apigw.tier1", bandKey: "apigw.tier2", bandFromMillions: 300 }],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: ["load_balancer"], stateful: false, availability: 0.9995, availabilitySource: "AWS API Gateway SLA 99.95%", availabilityUrl: "https://aws.amazon.com/api-gateway/sla/", cs2: 1,
    referenceUrl: "https://aws.amazon.com/api-gateway/pricing/",
  },
  {
    id: "load_balancer", label: "Load Balancer", example: "Elastic Load Balancing", idPrefix: "lb", role: "entry", core: true,
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "chart_tier", tiers: ["lb.small", "lb.medium", "lb.large"], defaultTier: "lb.small",
    maxReplicas: 10, replicasAdd: { read: true, write: true }, scalesOnDemand: false, bypassable: true, settings: {}, pricing: [INSTANCES],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "medium" },
    swapTargets: ["api_gateway"], stateful: false, availability: 0.9999, availabilitySource: "AWS ELB SLA 99.99%", availabilityUrl: "https://aws.amazon.com/elasticloadbalancing/sla/", cs2: 0.5,
    referenceUrl: "https://aws.amazon.com/elasticloadbalancing/pricing/", managedRedundancy: true,
  },
  {
    id: "compute", label: "Compute", example: "Containers on Fargate", idPrefix: "api", role: "compute", core: true,
    trait: "pass_through", latencyLaw: "queueing", capacity: "chart_tier", tiers: ["compute.small", "compute.medium", "compute.large"], defaultTier: "compute.small",
    maxReplicas: 100, replicasAdd: { read: true, write: true }, scalesOnDemand: true, bypassable: false, settings: {}, pricing: [INSTANCES],
    attributes: { consistency: "not_applicable", ops_effort: "high", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "low" },
    swapTargets: ["serverless"], stateful: false, availability: 0.995, ...EC2_SLA, cs2: 1, referenceUrl: "https://aws.amazon.com/fargate/pricing/",
  },
  {
    id: "serverless", label: "Serverless Function", example: "AWS Lambda", idPrefix: "fn", role: "compute", core: true,
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["function"], defaultTier: "function",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    pricing: [{ component: "requests", driver: "requests", priceKey: "function" }],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "possible", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: ["compute"], stateful: false, availability: 0.9995, availabilitySource: "AWS Lambda SLA 99.95%", availabilityUrl: "https://aws.amazon.com/lambda/sla/", cs2: 1.2,
    referenceUrl: "https://aws.amazon.com/lambda/pricing/",
  },
  {
    id: "relational_db", label: "Relational Database", example: "Managed PostgreSQL (RDS)", idPrefix: "db", role: "datastore", core: true,
    trait: "sink", latencyLaw: "queueing", capacity: "chart_tier", tiers: ["sql.small", "sql.medium", "sql.large"], defaultTier: "sql.small",
    maxReplicas: 16, replicasAdd: { read: true, write: false }, scalesOnDemand: false, bypassable: false,
    replica: { capacityFrom: "sql.medium", priceKey: "sql.replica" }, settings: { storageGb: 100 },
    pricing: [
      { component: "instances", driver: "primary_months", priceByTier: true },
      { component: "read_replicas", driver: "read_replica_months", priceKey: "sql.replica" },
      { component: "storage", driver: "gb_stored", priceKey: "sql.storage" },
    ],
    attributes: { consistency: "strong", ops_effort: "medium", cold_start: "none", schema_rigidity: "rigid", vendor_lock_in: "low" },
    swapTargets: ["nosql_db"], stateful: true, availability: 0.995, availabilitySource: "AWS RDS SLA, Single-AZ 99.5% (Multi-AZ 99.95%)", availabilityUrl: "https://aws.amazon.com/rds/sla/", cs2: 1.5,
    referenceUrl: "https://aws.amazon.com/rds/postgresql/pricing/",
  },
  {
    id: "nosql_db", label: "NoSQL Database", example: "Amazon DynamoDB (on-demand)", idPrefix: "nosql", role: "datastore", core: true,
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["nosql.read"], defaultTier: "nosql.read",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: { storageGb: 100 },
    pricing: [
      { component: "reads", driver: "read_requests", priceKey: "nosql.read", advancedUnits: "read_units" },
      { component: "writes", driver: "write_requests", priceKey: "nosql.write", advancedUnits: "write_units" },
      { component: "storage", driver: "gb_stored", priceKey: "nosql.storage" },
    ],
    attributes: { consistency: "configurable", ops_effort: "low", cold_start: "none", schema_rigidity: "flexible", vendor_lock_in: "high" },
    swapTargets: ["relational_db"], stateful: true, availability: 0.9999, availabilitySource: "AWS DynamoDB SLA 99.99%", availabilityUrl: "https://aws.amazon.com/dynamodb/sla/", cs2: 1,
    referenceUrl: "https://aws.amazon.com/dynamodb/pricing/on-demand/",
  },
  {
    id: "object_storage", label: "Object Storage", example: "Amazon S3", idPrefix: "store", role: "datastore", core: true,
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["objectstore"], defaultTier: "objectstore",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: { storageGb: 100 },
    assumedLatencyMs: 20, assumedLatencySource: "Assumption: object storage takes 20 ms (the chart gives no latency)",
    pricing: [{ component: "storage", driver: "gb_stored", priceKey: "objectstore" }],
    attributes: { consistency: "strong", ops_effort: "low", cold_start: "none", schema_rigidity: "flexible", vendor_lock_in: "medium" },
    swapTargets: [], stateful: true, availability: 0.999, availabilitySource: "Amazon S3 SLA 99.9%", availabilityUrl: "https://aws.amazon.com/s3/sla/", cs2: 1,
    referenceUrl: "https://aws.amazon.com/s3/pricing/",
  },
  {
    id: "memory_cache", label: "In-Memory Cache", example: "Redis (ElastiCache)", idPrefix: "cache", role: "cache", core: true,
    trait: "read_absorber", latencyLaw: "queueing", capacity: "chart_tier", tiers: ["cache.small", "cache.medium", "cache.large"], defaultTier: "cache.small",
    maxReplicas: 20, replicasAdd: { read: true, write: true }, scalesOnDemand: false, bypassable: false, settings: { hitRatio: 0.8 }, pricing: [INSTANCES],
    attributes: { consistency: "eventual", ops_effort: "medium", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "low" },
    swapTargets: [], stateful: true, availability: 0.995, availabilitySource: "AWS ElastiCache SLA 99.9% Multi-AZ (per-node estimate 99.5%)", availabilityUrl: "https://aws.amazon.com/elasticache/sla/", cs2: 0.5,
    memoryGB: { "cache.small": 3, "cache.medium": 6, "cache.large": 13 }, referenceUrl: "https://aws.amazon.com/elasticache/pricing/", insertAs: "cache",
  },
  {
    id: "message_queue", label: "Message Queue", example: "Amazon SQS (standard)", idPrefix: "queue", role: "queue", core: true,
    trait: "buffer", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["queue"], defaultTier: "queue",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 5, assumedLatencySource: "Assumption: the managed queue takes 5 ms, as the broker does (the chart gives none)",
    pricing: [{ component: "requests", driver: "requests", priceKey: "queue", advancedUnits: "sqs_chunks" }],
    attributes: { consistency: "eventual", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: ["message_broker"], stateful: true, availability: 0.999, availabilitySource: "AWS SQS SLA 99.9%", availabilityUrl: "https://aws.amazon.com/messaging/sla/", cs2: 1,
    referenceUrl: "https://aws.amazon.com/sqs/pricing/", insertAs: "queue",
  },
  {
    id: "message_broker", label: "Message Broker", example: "Managed Kafka / RabbitMQ", idPrefix: "broker", role: "queue", core: true,
    trait: "buffer", latencyLaw: "flat_until_limit", capacity: "chart_tier", tiers: ["broker.small", "broker.medium", "broker.large"], defaultTier: "broker.small",
    maxReplicas: 10, replicasAdd: { read: true, write: true }, scalesOnDemand: false, bypassable: false, settings: {}, pricing: [INSTANCES],
    attributes: { consistency: "eventual", ops_effort: "high", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "low" },
    swapTargets: ["message_queue"], stateful: true, availability: 0.995, availabilitySource: "Amazon MQ / MSK SLA 99.9% (per-broker estimate 99.5%)", availabilityUrl: "https://aws.amazon.com/amazon-mq/sla/", cs2: 1,
    referenceUrl: "https://aws.amazon.com/msk/pricing/",
  },
  // ---- types beyond the base price chart ----
  {
    id: "cdn", label: "CDN", example: "Amazon CloudFront", idPrefix: "cdn", role: "entry", core: false,
    referenceUrl: "https://aws.amazon.com/cloudfront/pricing/",
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["cdn"], defaultTier: "cdn",
    // it answers no reads by itself until its hit ratio is set
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: true, settings: { hitRatio: 0 },
    assumedLatencyMs: 0, assumedLatencySource: "Assumption: CDN edge latency not modelled (0 ms)",
    pricing: [{ component: "egress", driver: "gb_out", priceKey: "cdn" }],
    attributes: { consistency: "eventual", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "medium" },
    swapTargets: [], stateful: false, availability: 0.999, availabilitySource: "AWS CloudFront SLA 99.9%", availabilityUrl: "https://aws.amazon.com/cloudfront/sla/", cs2: 1,
  },
  {
    id: "virtual_machine", label: "Virtual Machine", example: "Amazon EC2", idPrefix: "vm", role: "compute", core: false,
    referenceUrl: "https://aws.amazon.com/ec2/pricing/on-demand/",
    trait: "pass_through", latencyLaw: "queueing", capacity: "user",
    tiers: ["vm.t4g.micro", "vm.t4g.small", "vm.t4g.medium", "vm.t4g.large", "vm.t4g.xlarge", "vm.t3.micro", "vm.t3.small", "vm.t3.medium", "vm.t3.large", "vm.t3.xlarge", "vm.m7g.medium", "vm.m7g.large", "vm.m7g.xlarge", "vm.m7g.2xlarge", "vm.c7g.medium", "vm.c7g.large", "vm.r7g.medium", "vm.r7g.large", "vm.r7g.xlarge", "vm.r7g.2xlarge"],
    defaultTier: "vm.m7g.large", maxReplicas: 100, replicasAdd: { read: true, write: true }, scalesOnDemand: true, bypassable: false, settings: {},
    assumedLatencyMs: 20, assumedLatencySource: "Assumption: VM base latency 20 ms, as compute (the chart gives none)", pricing: [INSTANCES],
    attributes: { consistency: "not_applicable", ops_effort: "high", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "low" },
    swapTargets: ["compute"], stateful: false, availability: 0.995, ...EC2_SLA, cs2: 1,
  },
  {
    id: "worker", label: "Background Worker", example: "Queue consumer service", idPrefix: "worker", role: "consumer", core: false,
    referenceUrl: "https://aws.amazon.com/fargate/pricing/",
    trait: "pass_through", latencyLaw: "queueing", capacity: "consumer", tiers: ["worker"], defaultTier: "worker",
    maxReplicas: 100, replicasAdd: { read: true, write: true }, scalesOnDemand: true, bypassable: false, settings: {},
    assumedLatencyMs: 20, assumedLatencySource: "Assumption: worker base latency 20 ms, as compute (the chart gives none)", pricing: [INSTANCES],
    attributes: { consistency: "not_applicable", ops_effort: "medium", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "low" },
    swapTargets: [], stateful: false, availability: 0.995, ...EC2_SLA, cs2: 1,
  },
  {
    id: "pubsub", label: "Pub/Sub", example: "Amazon SNS", idPrefix: "topic", role: "queue", core: false,
    referenceUrl: "https://aws.amazon.com/sns/pricing/",
    trait: "buffer", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["pubsub"], defaultTier: "pubsub",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 5, assumedLatencySource: "Assumption: 5 ms, as the managed queue", pricing: [{ component: "publishes", driver: "requests", priceKey: "pubsub" }],
    attributes: { consistency: "eventual", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 0.999, availabilitySource: "AWS SNS SLA 99.9%", availabilityUrl: "https://aws.amazon.com/messaging/sla/", cs2: 1,
  },
  {
    id: "websocket", label: "WebSocket Server", example: "API Gateway WebSocket", idPrefix: "ws", role: "realtime", core: false,
    referenceUrl: "https://aws.amazon.com/api-gateway/pricing/",
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["websocket"], defaultTier: "websocket",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 5, assumedLatencySource: "Assumption: 5 ms, as the API gateway", pricing: [{ component: "messages", driver: "requests", priceKey: "websocket" }],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: true, availability: 0.9995, availabilitySource: "AWS API Gateway SLA 99.95%", availabilityUrl: "https://aws.amazon.com/api-gateway/sla/", cs2: 1,
  },
  {
    id: "search", label: "Search Engine", example: "Amazon OpenSearch", idPrefix: "search", role: "datastore", core: false,
    referenceUrl: "https://aws.amazon.com/opensearch-service/pricing/",
    trait: "sink", latencyLaw: "queueing", capacity: "user", tiers: ["search"], defaultTier: "search",
    maxReplicas: 10, replicasAdd: { read: true, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 10, assumedLatencySource: "Assumption: 10 ms search latency (the chart gives none)", pricing: [INSTANCES],
    attributes: { consistency: "eventual", ops_effort: "medium", cold_start: "none", schema_rigidity: "flexible", vendor_lock_in: "medium" },
    swapTargets: [], stateful: true, availability: 0.995, availabilitySource: "Amazon OpenSearch SLA 99.9% (per-node estimate 99.5%)", availabilityUrl: "https://aws.amazon.com/opensearch-service/sla/", cs2: 1.5,
  },
  // ---- added for reviewing real systems: priced from the chart where it has a row, otherwise from the AWS price list ----
  {
    id: "dns", label: "DNS", example: "Amazon Route 53", idPrefix: "dns", role: "entry", core: false,
    referenceUrl: "https://aws.amazon.com/route53/pricing/",
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["dns.zone"], defaultTier: "dns.zone",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 0, assumedLatencySource: "Assumption: clients keep the answer, so a lookup adds no time to most requests",
    pricing: [
      { component: "zones", driver: "monthly_units", priceKey: "dns.zone", unit: "zone-months", setting: { key: "zones", label: "Hosted zones", default: 1 } },
      { component: "queries", driver: "units_per_request", priceKey: "dns.query", per: 1000000, unit: "million queries", setting: { key: "queries", label: "DNS queries per request", default: 0.1 } },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 1, availabilitySource: "Amazon Route 53 SLA 100%", availabilityUrl: "https://aws.amazon.com/route53/sla/", cs2: 1,
  },
  {
    id: "firewall", label: "Web Firewall", example: "AWS WAF", idPrefix: "waf", role: "security", core: false,
    referenceUrl: "https://aws.amazon.com/waf/pricing/",
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["waf.acl"], defaultTier: "waf.acl",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 1, assumedLatencySource: "Assumption: checking a request takes 1 ms",
    pricing: [
      { component: "access_list", driver: "monthly_units", priceKey: "waf.acl", unit: "list-months", setting: { key: "lists", label: "Access lists", default: 1 } },
      { component: "rules", driver: "monthly_units", priceKey: "waf.rule", unit: "rule-months", setting: { key: "rules", label: "Rules", default: 5 } },
      { component: "requests", driver: "requests", priceKey: "waf.request" },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "medium" },
    swapTargets: [], stateful: false, availability: 0.9995, availabilitySource: "AWS WAF SLA 99.95%", availabilityUrl: "https://aws.amazon.com/waf/sla/", cs2: 1,
  },
  {
    id: "auth", label: "Login Service", example: "Amazon Cognito", idPrefix: "auth", role: "security", core: false,
    referenceUrl: "https://aws.amazon.com/cognito/pricing/",
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["auth"], defaultTier: "auth",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 50, assumedLatencySource: "Assumption: a login or token check takes 50 ms",
    pricing: [
      { component: "users", driver: "monthly_units", priceKey: "auth", unit: "monthly active users", setting: { key: "users", label: "Monthly active users above the free 10,000", default: 1000 } },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: true, availability: 0.999, availabilitySource: "Amazon Cognito SLA 99.9%", availabilityUrl: "https://aws.amazon.com/cognito/sla/", cs2: 1,
  },
  {
    id: "nat_gateway", label: "NAT Gateway", example: "Private subnets to the internet", idPrefix: "nat", role: "gateway", core: false,
    referenceUrl: "https://aws.amazon.com/vpc/pricing/",
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["nat.base"], defaultTier: "nat.base",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 1, assumedLatencySource: "Assumption: address translation takes 1 ms",
    pricing: [
      { component: "gateways", driver: "monthly_units", priceKey: "nat.base", unit: "gateway-months", setting: { key: "gateways", label: "Gateways, one per zone", default: 2 } },
      { component: "data", driver: "gb_moved", of: "all", priceKey: "nat.data" },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 0.999, availabilitySource: "Amazon VPC NAT Gateway SLA 99.9%", availabilityUrl: "https://aws.amazon.com/vpc/sla/", cs2: 1,
  },
  {
    id: "workflow", label: "Workflow", example: "AWS Step Functions", idPrefix: "flow", role: "compute", core: false,
    referenceUrl: "https://aws.amazon.com/step-functions/pricing/",
    trait: "pass_through", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["workflow"], defaultTier: "workflow",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 50, assumedLatencySource: "Assumption: starting a run and moving between its steps takes 50 ms",
    pricing: [
      { component: "steps", driver: "units_per_request", priceKey: "workflow", per: 1000, unit: "thousand steps", setting: { key: "steps", label: "Steps per run", default: 5 } },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: true, availability: 0.999, availabilitySource: "AWS Step Functions SLA 99.9%", availabilityUrl: "https://aws.amazon.com/step-functions/sla/", cs2: 1,
  },
  {
    id: "event_bus", label: "Event Bus", example: "Amazon EventBridge", idPrefix: "bus", role: "queue", core: false,
    referenceUrl: "https://aws.amazon.com/eventbridge/pricing/",
    trait: "buffer", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["events"], defaultTier: "events",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 20, assumedLatencySource: "Assumption: publishing an event takes 20 ms",
    pricing: [
      { component: "events", driver: "requests", priceKey: "events" },
    ],
    attributes: { consistency: "eventual", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 0.9999, availabilitySource: "Amazon EventBridge SLA 99.99%", availabilityUrl: "https://aws.amazon.com/eventbridge/sla/", cs2: 1,
  },
  {
    id: "data_stream", label: "Data Stream", example: "Kinesis Data Streams", idPrefix: "stream", role: "queue", core: false,
    referenceUrl: "https://aws.amazon.com/kinesis/data-streams/pricing/",
    trait: "buffer", latencyLaw: "flat_until_limit", capacity: "user", tiers: ["stream"], defaultTier: "stream",
    documentedCapacity: { value: 1000, source: "AWS: one shard takes 1,000 records a second", url: "https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html" },
    maxReplicas: 200, replicasAdd: { read: true, write: true }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 20, assumedLatencySource: "Assumption: writing a record takes 20 ms",
    pricing: [
      INSTANCES,
    ],
    attributes: { consistency: "eventual", ops_effort: "medium", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: true, availability: 0.999, availabilitySource: "Amazon Kinesis Data Streams SLA 99.9%", availabilityUrl: "https://aws.amazon.com/kinesis/sla/", cs2: 1,
  },
  {
    id: "document_db", label: "Document Database", example: "Amazon DocumentDB (MongoDB API)", idPrefix: "doc", role: "datastore", core: false,
    referenceUrl: "https://aws.amazon.com/documentdb/pricing/",
    trait: "sink", latencyLaw: "queueing", capacity: "user", tiers: ["docdb.medium", "docdb.large", "docdb.xlarge"], defaultTier: "docdb.medium",
    maxReplicas: 16, replicasAdd: { read: true, write: false }, scalesOnDemand: false, bypassable: false, settings: { storageGb: 100 },
    assumedLatencyMs: 5, assumedLatencySource: "Assumption: 5 ms, as the relational database",
    pricing: [
      INSTANCES,
      { component: "storage", driver: "gb_stored", priceKey: "docdb.storage", shared: true },
      { component: "disk_operations", driver: "units_per_request", priceKey: "docdb.io", per: 1000000, unit: "million operations", setting: { key: "io", label: "Disk operations per request", default: 1 } },
    ],
    attributes: { consistency: "configurable", ops_effort: "medium", cold_start: "none", schema_rigidity: "flexible", vendor_lock_in: "medium" },
    swapTargets: [], stateful: true, availability: 0.995, availabilitySource: "Amazon DocumentDB SLA, 99.99% on several zones (per-instance estimate 99.5%)", availabilityUrl: "https://aws.amazon.com/documentdb/sla/", cs2: 1.5,
  },
  {
    id: "vector_store", label: "Vector Store", example: "OpenSearch Serverless", idPrefix: "vec", role: "datastore", core: false,
    referenceUrl: "https://aws.amazon.com/opensearch-service/pricing/",
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["vectors.ocu"], defaultTier: "vectors.ocu",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: { storageGb: 10 },
    assumedLatencyMs: 20, assumedLatencySource: "Assumption: a similarity search takes 20 ms",
    pricing: [
      { component: "compute", driver: "monthly_units", priceKey: "vectors.ocu", unit: "unit-months", setting: { key: "ocu", label: "Compute units (OCU)", default: 2 } },
      { component: "storage", driver: "gb_stored", priceKey: "vectors.storage" },
    ],
    attributes: { consistency: "eventual", ops_effort: "low", cold_start: "none", schema_rigidity: "flexible", vendor_lock_in: "medium" },
    swapTargets: [], stateful: true, availability: 0.999, availabilitySource: "Estimate 99.9%: AWS's OpenSearch SLA depends on the setup", availabilityUrl: "https://aws.amazon.com/opensearch-service/sla/", cs2: 1,
  },
  {
    id: "file_storage", label: "Shared File System", example: "Amazon EFS", idPrefix: "files", role: "datastore", core: false,
    referenceUrl: "https://aws.amazon.com/efs/pricing/",
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["files"], defaultTier: "files",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: { storageGb: 100 },
    assumedLatencyMs: 3, assumedLatencySource: "Assumption: a file operation takes 3 ms",
    pricing: [
      { component: "storage", driver: "gb_stored", priceKey: "files" },
      { component: "reads", driver: "gb_moved", of: "read", priceKey: "files.read" },
      { component: "writes", driver: "gb_moved", of: "write", priceKey: "files.write" },
    ],
    attributes: { consistency: "strong", ops_effort: "low", cold_start: "none", schema_rigidity: "flexible", vendor_lock_in: "low" },
    swapTargets: [], stateful: true, availability: 0.9999, availabilitySource: "Amazon EFS SLA 99.99%", availabilityUrl: "https://aws.amazon.com/efs/sla/", cs2: 1,
  },
  {
    id: "warehouse", label: "Data Warehouse", example: "Redshift Serverless", idPrefix: "dw", role: "datastore", core: false,
    referenceUrl: "https://aws.amazon.com/redshift/pricing/",
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["warehouse"], defaultTier: "warehouse",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: { storageGb: 100 },
    assumedLatencyMs: 1000, assumedLatencySource: "Assumption: an analytics query takes 1 second",
    pricing: [
      { component: "compute", driver: "monthly_units", priceKey: "warehouse", unit: "RPU-hours", setting: { key: "rpu_hours", label: "RPU-hours a month", default: 240 } },
      { component: "storage", driver: "gb_stored", priceKey: "warehouse.storage" },
    ],
    attributes: { consistency: "strong", ops_effort: "low", cold_start: "none", schema_rigidity: "rigid", vendor_lock_in: "medium" },
    swapTargets: [], stateful: true, availability: 0.999, availabilitySource: "Estimate 99.9%: AWS's Redshift SLA depends on the setup", availabilityUrl: "https://aws.amazon.com/redshift/sla/", cs2: 1,
  },
  {
    id: "ai_model", label: "AI Model", example: "Amazon Bedrock (Nova)", idPrefix: "llm", role: "external", core: false,
    referenceUrl: "https://aws.amazon.com/bedrock/pricing/",
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["model.micro", "model.lite", "model.pro"], defaultTier: "model.lite", fixedTier: true,
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 1500, assumedLatencySource: "Assumption: a full answer takes 1.5 seconds; longer answers take more",
    pricing: [
      { component: "input_tokens", driver: "units_per_request", tierSuffix: "", per: 1000000, unit: "million tokens", setting: { key: "tokens_in", label: "Input tokens per request", default: 1000 } },
      { component: "output_tokens", driver: "units_per_request", tierSuffix: ".out", per: 1000000, unit: "million tokens", setting: { key: "tokens_out", label: "Output tokens per request", default: 300 } },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 0.999, availabilitySource: "Amazon Bedrock SLA 99.9%", availabilityUrl: "https://aws.amazon.com/bedrock/sla/", cs2: 1,
  },
  {
    id: "email", label: "Email", example: "Amazon SES", idPrefix: "mail", role: "external", core: false,
    referenceUrl: "https://aws.amazon.com/ses/pricing/",
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "elastic", tiers: ["email"], defaultTier: "email",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 100, assumedLatencySource: "Assumption: handing over an email takes 100 ms",
    pricing: [
      { component: "emails", driver: "units_per_request", priceKey: "email", per: 1000, unit: "thousand emails", setting: { key: "emails", label: "Emails per request", default: 1 } },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 0.999, availabilitySource: "Estimate 99.9%: AWS's page gives no percentage", availabilityUrl: "https://aws.amazon.com/ses/sla/", cs2: 1,
  },
  {
    id: "external_api", label: "External Service", example: "Payments, maps or a partner's API", idPrefix: "ext", role: "external", core: false,
    trait: "sink", latencyLaw: "flat_until_limit", capacity: "user", tiers: ["external"], defaultTier: "external",
    maxReplicas: 1, replicasAdd: { read: false, write: false }, scalesOnDemand: false, bypassable: false, settings: {},
    assumedLatencyMs: 200, assumedLatencySource: "Assumption: a call over the internet takes 200 ms",
    pricing: [
      { component: "fee", driver: "monthly_units", priceKey: "external", unit: "dollars", setting: { key: "fee", label: "What it charges you a month ($)", default: 0 } },
    ],
    attributes: { consistency: "not_applicable", ops_effort: "low", cold_start: "none", schema_rigidity: "not_applicable", vendor_lock_in: "high" },
    swapTargets: [], stateful: false, availability: 0.999, availabilitySource: "Estimate 99.9%: use the provider's own figure", availabilityUrl: "https://aws.amazon.com/legal/service-level-agreements/", cs2: 1,
  },
];

/** Older type ids that load as today's. */
export const TYPE_ALIASES: Record<string, string> = { cache: "memory_cache" };

export function getType(id: string): ComponentType | undefined {
  const real = TYPE_ALIASES[id] ?? id;
  return REGISTRY.find((t) => t.id === real);
}

/** What people call the parts in a question. The ones with `needsVerb` a design may already have, so they count as a
 *  request only beside a word such as "swap" or "instead". The first that fits wins. */
export const SPOKEN_NAMES: { type: string; words: string; needsVerb?: true }[] = [
  { type: "nosql_db", words: "nosql|dynamo|mongo|cassandra|document (?:db|database|store)" },
  { type: "serverless", words: "serverless|lambda|functions?\\b" },
  { type: "message_broker", words: "kafka|rabbit|\\bmsk\\b|message broker" },
  { type: "message_queue", words: "\\bsqs\\b|(?:managed|message|simple) queue", needsVerb: true },
  { type: "relational_db", words: "\\bsql\\b|postgres|mysql|mariadb|aurora|relational", needsVerb: true },
  { type: "api_gateway", words: "api gateway", needsVerb: true },
  { type: "load_balancer", words: "load balancer|\\balb\\b", needsVerb: true },
  { type: "compute", words: "containers?\\b|fargate|\\bec2\\b", needsVerb: true },
];

/** The words for each part in a requirement, wider than what a question about a design uses. */
export const PART_WORDS: { type: string; re: string }[] = [
  { type: "nosql_db", re: String.raw`no-?sql|dynamo\s?db|document\s+(?:db|database|store)|mongo(?:db)?|cassandra` },
  { type: "memory_cache", re: String.raw`(?:in-?memory\s+)?cach(?:e|es|ing)|redis|memcached|valkey` },
  { type: "message_broker", re: String.raw`kafka|rabbit\s?mq|msk|(?:message\s+)?brokers?` },
  { type: "message_queue", re: String.raw`(?:(?:message|managed|job|task|work)\s+)?queues?|queu(?:e)?ing|sqs` },
  { type: "serverless", re: String.raw`serverless(?:\s+functions?)?|lambdas?(?:\s+functions?)?|cloud\s+functions?` },
  { type: "api_gateway", re: String.raw`api\s+gateways?` },
  { type: "load_balancer", re: String.raw`load\s+balanc(?:ers?|ing)|alb` },
  { type: "object_storage", re: String.raw`object\s+stor(?:e|es|age)|s3|blob\s+stor(?:e|age)` },
  { type: "relational_db", re: String.raw`(?:relational|sql)\s+(?:db|databases?|stores?)|postgres(?:ql)?|mysql|sql(?!\s+(?:db|databases?|stores?))` },
  { type: "compute", re: String.raw`containers?|fargate|ec2|virtual\s+machines?|vms?` },
];

/** The plain names a question uses for a part it replaces: "swap the queue for Kafka". */
export const PLAIN_NAMES: { type: string; re: RegExp }[] = [{ type: "message_queue", re: /\bqueues?\b/ }, { type: "memory_cache", re: /\bcache\b|\bredis\b/ }];

/** What a rule calls a part that is in the design already, when it names only what the part is for: "leave the gateway alone". */
export const ROLE_WORDS: { re: string; is: (t: ComponentType) => boolean }[] = [
  { re: String.raw`gateways?`, is: (t) => t.id === "api_gateway" }, { re: String.raw`(?:load\s+)?balancers?`, is: (t) => t.id === "load_balancer" },
  { re: String.raw`databases?|dbs?|data\s?stores?`, is: (t) => t.role === "datastore" && t.id !== "object_storage" }, { re: String.raw`queues?|brokers?`, is: (t) => t.trait === "buffer" },
  { re: String.raw`cach(?:e|es|ing)`, is: (t) => t.role === "cache" }, { re: String.raw`functions?`, is: (t) => t.id === "serverless" },
];

/** Parts that the engine models and that neither the Advisor nor the Architect adds by itself, by the names people use. */
export const OTHER_PART_WORDS: [type: string, re: RegExp][] = [
  ["cdn", /\bcdn\b|\bcloudfront\b|content\s+delivery/i], ["search", /\belastic\s?search\b|\bopen\s?search\b|\bsearch\s+(?:engine|cluster|service)\b/i], ["pubsub", /\bsns\b|\bpub\/?sub\b/i], ["dns", /\bdns\b|\broute\s?53\b/i],
  ["firewall", /\bwaf\b|\bfirewall\b/i], ["auth", /\bcognito\b|\blogin\s+service\b/i], ["nat_gateway", /\bnat\b/i], ["workflow", /\bstep\s+functions?\b/i], ["event_bus", /\bevent\s?bridge\b|\bevent\s+bus\b/i],
  ["data_stream", /\bkinesis\b|\bdata\s+stream\b/i], ["document_db", /\bdocumentdb\b/i], ["vector_store", /\bvector\s+(?:store|database|db)\b/i], ["file_storage", /\befs\b|\bshared\s+file\s+system\b/i],
  ["warehouse", /\bredshift\b|\bdata\s+warehouse\b/i], ["object_storage", /\bs3\b|\bobject\s+stor(?:e|age)\b/i], ["email", /\bamazon\s+ses\b/i], ["websocket", /\bwebsockets?\b/i], ["ai_model", /\bbedrock\b/i],
];

/** AWS's name for the service each part is billed under. */
export const BILLED_AS: Record<string, string> = {
  api_gateway: "Amazon API Gateway", websocket: "Amazon API Gateway", load_balancer: "Amazon Elastic Load Balancing", compute: "Amazon Elastic Container Service", worker: "Amazon Elastic Container Service",
  serverless: "AWS Lambda", virtual_machine: "Amazon Elastic Compute Cloud - Compute", relational_db: "Amazon Relational Database Service", nosql_db: "Amazon DynamoDB", object_storage: "Amazon Simple Storage Service",
  memory_cache: "Amazon ElastiCache", message_queue: "Amazon Simple Queue Service", pubsub: "Amazon Simple Notification Service", message_broker: "Amazon Managed Streaming for Apache Kafka", cdn: "Amazon CloudFront", search: "Amazon OpenSearch Service",
};

/** One part's name holds another's ("NoSQL", "SQL"): ruling out the outer one rules out the inner only when it is named itself. */
export const NAME_INSIDE = { outer: "nosql_db", inner: "relational_db", own: /\b(?:relational|postgres|mysql|sql\s+(?:db|database))/i };

/** The type an insert_cache / insert_queue change adds (registry flag `insertAs`). */
export function insertType(kind: "cache" | "queue"): ComponentType {
  const t = REGISTRY.find((x) => x.insertAs === kind);
  if (!t) throw new Error(`no registry type is marked insertAs: ${kind}`);
  return t;
}

/** Price ids that may appear as cost-only line items (rows with no canvas component). */
export const LINE_ITEM_HINTS: Record<string, string> = {
  "sql.storage": "GB-month of database storage",
  "pooler": "vCPU-hours of connection pooler",
  "nosql.storage": "GB-month of NoSQL storage",
  "objectstore": "GB-month of object storage",
  "dns.zone": "hosted zones",
  "dns.query": "millions of DNS queries",
  "waf.acl": "access lists",
  "waf.rule": "rules",
  "waf.resource": "protected resources (from February 2027)",
  "waf.request": "millions of WAF requests",
  "auth": "monthly active users beyond the free 10k",
  "email": "thousands of emails",
  "secrets": "secrets",
  "logging": "GB of logs ingested",
  "monitoring": "custom metrics",
  "nat.base": "NAT gateways",
  "nat.data": "GB through NAT",
  "k8s.cluster": "EKS clusters",
  "scheduler": "millions of runs (after 14M free)",
  "workflow": "thousands of steps",
  "batch": "instance-hours",
  "etl": "DPU-hours",
  "warehouse": "RPU-hours",
  "stream": "shards",
  "dlq": "millions of dead-letter queue requests",
};

/** Parts that hand each request or message to one of their targets, not to all of them. A design that sends several
 *  targets the full traffic from one of these is counted as drawn, and the engine points it out. */
export const SHARES_WORK: ReadonlySet<string> = new Set(["load_balancer", "message_queue"]);
