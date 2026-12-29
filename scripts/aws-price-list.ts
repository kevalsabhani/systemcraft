// Reads prices from the public AWS Price List API. Both price scripts use it, so each of our rows is asked for in one way.
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

const API = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws", HOURS = 730;
export const HOME = "us-east-1";
const PREFIX = /^(USE1|USE2|USW2|EU|EUC1|APS3|APS1)-/;

/** one AWS price: service, usage type without its region prefix, operation, where its volume band starts, units of ours */
export type Ask = [service: string, usage: string | string[], operation: string, units: number, from?: string];
const PG = "CreateDBInstance:0014", DOC = "CreateDBInstance:0023", VALKEY = "CreateCacheCluster:Valkey";
const fargate = (vcpu: number, gb: number): Ask[] => [["AmazonECS", "Fargate-vCPU-Hours:perCPU", "", vcpu * HOURS], ["AmazonECS", "Fargate-GB-Hours", "", gb * HOURS]];
const vm = (size: string): Ask[] => [["AmazonEC2", `BoxUsage:${size}`, "RunInstances", HOURS]];
const VMS = ["t4g.micro", "t4g.small", "t4g.medium", "t4g.large", "t4g.xlarge", "t3.micro", "t3.small", "t3.medium", "t3.large", "t3.xlarge", "m7g.medium", "m7g.large", "m7g.xlarge", "m7g.2xlarge", "c7g.medium", "c7g.large", "r7g.medium", "r7g.large", "r7g.xlarge", "r7g.2xlarge"];
const model = (name: string, way: string): Ask[] => [["AmazonBedrock", `Nova${name}-${way}-tokens`, "", 1000]];
/** our price id → the AWS prices it is made of */
export const ROWS: Record<string, Ask[]> = {
  "compute.small": fargate(1, 2), "compute.medium": fargate(2, 4), "compute.large": fargate(4, 8), worker: fargate(2, 4),
  "function.gb_second": [["AWSLambda", "Lambda-GB-Second", "", 1]],
  function: [["AWSLambda", "Lambda-GB-Second", "", 50_000], ["AWSLambda", "Request", "", 1e6]],
  "apigw.tier1": [["AmazonApiGateway", "ApiGatewayHttpRequest", "ApiGatewayHttpApi", 1e6]], "apigw.tier2": [["AmazonApiGateway", "ApiGatewayHttpRequest", "ApiGatewayHttpApi", 1e6, "300000000"]],
  websocket: [["AmazonApiGateway", "ApiGatewayMessage", "ApiGatewayWebSocket", 1e6]],
  "sql.small": [["AmazonRDS", "InstanceUsage:db.t4g.medium", PG, HOURS]], "sql.medium": [["AmazonRDS", "InstanceUsage:db.m7g.large", PG, HOURS]], "sql.large": [["AmazonRDS", ["InstanceUsage:db.m7g.xl", "InstanceUsage:db.m7g.xlarge"], PG, HOURS]],
  "sql.replica": [["AmazonRDS", "InstanceUsage:db.m7g.large", PG, HOURS]], "sql.storage": [["AmazonRDS", "RDS:GP3-Storage", "CreateDBInstance", 1]], "sql.cpu_credit": [["AmazonRDS", "CPUCredits:db.t4g", PG, 1]], pooler: [["AmazonRDS", "RDS:ProxyUsage", "CreateDBProxy:0014", 1]],
  "nosql.read": [["AmazonDynamoDB", "ReadRequestUnits", "PayPerRequestThroughput", 1e6]], "nosql.write": [["AmazonDynamoDB", "WriteRequestUnits", "PayPerRequestThroughput", 1e6]], "nosql.storage": [["AmazonDynamoDB", "TimedStorage-ByteHrs", "", 1, "25"]],
  "cache.small": [["AmazonElastiCache", "NodeUsage:cache.t4g.medium", VALKEY, HOURS]], "cache.medium": [["AmazonElastiCache", "NodeUsage:cache.m7g.large", VALKEY, HOURS]], "cache.large": [["AmazonElastiCache", "NodeUsage:cache.r7g.large", VALKEY, HOURS]],
  "broker.small": [["AmazonMSK", "Kafka.t3.small", "RunBroker", HOURS]], "broker.medium": [["AmazonMSK", "Kafka.m7g.large", "RunBroker", HOURS]], "broker.large": [["AmazonMSK", "Kafka.m7g.xlarge", "RunBroker", HOURS]],
  queue: [["AWSQueueService", ["Requests-RBP", "Requests-Tier1"], "", 1e6]], dlq: [["AWSQueueService", ["Requests-RBP", "Requests-Tier1"], "", 1e6]], pubsub: [["AmazonSNS", "Requests-Tier1", "", 1e6, "1000000"]], events: [["AWSEvents", "Event-64K-Chunks", "PutEvents", 1e6]],
  stream: [["AmazonKinesis", "Storage-ShardHour", "shardHourStorage", HOURS]], "stream.put": [["AmazonKinesis", "PutRequestPayloadUnits", "PutRequest", 1e6]],
  objectstore: [["AmazonS3", "TimedStorage-ByteHrs", "", 1]], "objectstore.write": [["AmazonS3", "Requests-Tier1", "", 1e6]], "objectstore.read": [["AmazonS3", "Requests-Tier2", "", 1e6]],
  "alb.hour": [["AWSELB", "LoadBalancerUsage", "LoadBalancing:Application", 1]], "alb.lcu": [["AWSELB", "LCUUsage", "LoadBalancing:Application", 1]],
  "logs.ingest": [["AmazonCloudWatch", "DataProcessing-Bytes", "PutLogEvents", 1]], "zone.transfer": [["AWSDataTransfer", "DataTransfer-Regional-Bytes", "", 1]],
  ...Object.fromEntries(["0", "10240", "51200", "153600"].map((from, i) => [`egress.${i + 1}`, [["AWSDataTransfer", "DataTransfer-Out-Bytes", "", 1, from]] as Ask[]])),
  search: [["AmazonES", "ESInstance:c6g.large", "ESDomain", HOURS]], "vectors.ocu": [["AmazonES", "SearchOCU", "SearchOCU", HOURS]], "vectors.storage": [["AmazonES", "StorageUsedInWarmByteHour", "StorageUsedInWarmByteHour", 1]],
  "waf.acl": [["awswaf", "WebACLV2", "", 1]], "waf.rule": [["awswaf", "RuleV2", "", 1]], "waf.request": [["awswaf", "RequestV2-Tier1", "", 1e6]], auth: [["AmazonCognito", "CognitoEssentialsMAU", "CognitoEssentialsOperation", 1]], email: [["AmazonSES", "Recipients", "Send", 1000]],
  workflow: [["AmazonStates", "StateTransition", "", 1000]], files: [["AmazonEFS", "TimedStorage-ByteHrs", "", 1]], "files.read": [["AmazonEFS", "ETDataAccess-Bytes", "Read", 1]], "files.write": [["AmazonEFS", "ETDataAccess-Bytes", "Write", 1]],
  "docdb.medium": [["AmazonDocDB", "InstanceUsage:db.t4g.medium", DOC, HOURS]], "docdb.large": [["AmazonDocDB", "InstanceUsage:db.r6g.large", DOC, HOURS]], "docdb.xlarge": [["AmazonDocDB", "InstanceUsage:db.r6g.xl", DOC, HOURS]],
  "docdb.storage": [["AmazonDocDB", "StorageUsage", DOC, 1]], "docdb.io": [["AmazonDocDB", "StorageIOUsage", DOC, 1e6]], "docdb.cpu_credit": [["AmazonDocDB", "CPUCredits:db.t4g", DOC, 1]],
  warehouse: [["AmazonRedshift", "Redshift:ServerlessUsage", "RunServerlessCompute:001", 1]], "warehouse.storage": [["AmazonRedshift", "RMS:Serverless", "", 1]],
  "model.micro": model("Micro", "input"), "model.micro.out": model("Micro", "output"), "model.lite": model("Lite", "input"), "model.lite.out": model("Lite", "output"), "model.pro": model("Pro", "input"), "model.pro.out": model("Pro", "output"),
  ...Object.fromEntries(VMS.map((s) => [`vm.${s}`, vm(s)])), "vm.t3.cpu_credit": [["AmazonEC2", "CPUCredits:t3", "T3CPUCredits", 1]], "vm.t4g.cpu_credit": [["AmazonEC2", "CPUCredits:t4g", "T4GCPUCredits", 1]],
  "nat.base": [["AmazonEC2", "NatGateway-Hours", "NatGateway", HOURS]], "nat.data": [["AmazonEC2", "NatGateway-Bytes", "NatGateway", 1]],
  secrets: [["AWSSecretsManager", ["AWSSecretsManager-Secrets", "AWSSecretsManager-Secret"], "", 1]], monitoring: [["AmazonCloudWatch", "CW:MetricMonitorUsage", "", 1]], logging: [["AmazonCloudWatch", "DataProcessing-Bytes", "PutLogEvents", 1]],
  "k8s.cluster": [["AmazonEKS", "AmazonEKS-Hours:perCluster", "CreateOperation", HOURS]], etl: [["AWSGlue", "ETL-DPU-Hour", "Jobrun", 1]],
  scheduler: [["AWSEvents", "ScheduledInvocation", "Invocation", 1e6, "14000000"]],
  batch: [["AmazonECS", "Fargate-vCPU-Hours:perCPU", "", 2], ["AmazonECS", "Fargate-GB-Hours", "", 4]],
};
/** Sold at one price for the whole world, or by where the visitors are (the figures for North America). */
export const WORLD_ROWS: Record<string, Ask[]> = {
  "dns.zone": [["AmazonRoute53", "HostedZone", "", 1]], "dns.query": [["AmazonRoute53", "DNS-Queries", "", 1e6]],
  "cdn.request": [["AmazonCloudFront", "US-Requests-Tier2-HTTPS", "", 1e6]],
  ...Object.fromEntries(["0", "10240", "51200", "153600"].map((from, i) => [`cdn.${i + 1}`, [["AmazonCloudFront", "US-DataTransfer-Out-Bytes", "", 1, from]] as Ask[]])),
};
const key = (usage: string, operation: string, from: string) => `${usage}|${operation}|${from}`;

/** One CSV line. AWS quotes its values but not the empty ones, so splitting on "," alone would move the columns. */
function cells(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)) out.push(m[1] ?? m[2]);
  return out;
}

/** Every asked-for price of one service in one region (null: the file for the whole world). A price listed twice must be the same both times. */
async function readService(service: string, region: string | null, rows: Record<string, Ask[]>, tries = 3): Promise<Map<string, number>> {
  try { return await readOnce(service, region, rows); }
  catch (e) {
    // a lost connection is tried again from the start of the file; a price that looks wrong is not
    if (tries <= 1 || !(e instanceof TypeError || (e as Error).name === "TimeoutError")) throw e;
    console.error(`${service} ${region ?? ""}: the connection was lost, trying again`);
    await new Promise((r) => setTimeout(r, 5_000));
    return readService(service, region, rows, tries - 1);
  }
}
async function readOnce(service: string, region: string | null, rows: Record<string, Ask[]>): Promise<Map<string, number>> {
  const want = new Set(Object.values(rows).flat().filter((a) => a[0] === service).flatMap(([, u, op, , from]) => [u].flat().map((x) => key(x, op, from ?? "0"))));
  const res = await fetch(`${API}/${service}/current/${region ? `${region}/` : ""}index.csv`, { signal: AbortSignal.timeout(600_000) });
  if (res.status === 404 || res.status === 403) return new Map(); // the service is not sold there
  if (!res.ok || !res.body) throw new Error(`${service} ${region}: HTTP ${res.status}`);
  const out = new Map<string, number>();
  let at: { usage: number; operation: number } | null = null;
  for await (const line of createInterface({ input: Readable.fromWeb(res.body as never), crlfDelay: Infinity })) {
    if (at && !line.includes('"OnDemand"')) continue; // most lines are reserved prices
    const c = cells(line);
    if (!at) { const head = c.map((x) => x.toLowerCase()); if (head.includes("usagetype")) at = { usage: head.indexOf("usagetype"), operation: head.indexOf("operation") }; continue; }
    if (c[3] !== "OnDemand") continue;
    const k = key((c[at.usage] ?? "").replace(PREFIX, ""), c[at.operation] ?? "", c[6]);
    if (!want.has(k)) continue;
    const usd = Number(c[9]);
    if (!/^USD\b/.test(c[10] ?? "")) throw new Error(`${service} ${region} ${k}: not in dollars`);
    if (out.has(k) && out.get(k) !== usd) throw new Error(`${service} ${region} ${k}: two prices, ${out.get(k)} and ${usd}`);
    out.set(k, usd);
  }
  return out;
}

/** The asked-for rows in our units. A row AWS does not list there is left out. */
export async function readRows(rows: Record<string, Ask[]>, region: string | null): Promise<Record<string, number>> {
  const services = [...new Set(Object.values(rows).flat().map(([s]) => s))];
  const found = new Map<string, Map<string, number>>();
  await Promise.all(services.map(async (s) => { found.set(s, await readService(s, region, rows)); }));
  const out: Record<string, number> = {};
  for (const [id, asks] of Object.entries(rows)) {
    const parts = asks.map(([s, u, op, units, from]) => { const p = [u].flat().map((x) => found.get(s)!.get(key(x, op, from ?? "0"))).find((x) => x !== undefined); return p === undefined ? null : p * units; });
    if (parts.every((p) => p !== null)) out[id] = Number((parts as number[]).reduce((a, b) => a + b, 0).toPrecision(10));
  }
  return out;
}
