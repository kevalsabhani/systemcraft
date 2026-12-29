// Azure's nearest equivalent of each AWS price row, for the cloud comparison. Prices: azure-prices.json, from the Azure
// Retail Prices API (https://prices.azure.com/api/retail/prices), pay-as-you-go, East US. `npm run prices` reads them
// again. The engine's verdicts never use this file. A row that is missing here has no equivalent we can price.
import AZURE_JSON from "./azure-prices.json";

const P = AZURE_JSON.prices;
const p = (k: keyof typeof P) => Number(P[k]);
const HOURS = 730;
const container = (vcpu: number, gb: number) => HOURS * (vcpu * p("container.vcpu_hour") + gb * p("container.gb_hour"));

export interface AzureRow {
  /** USD for one unit of the AWS row: an instance-month, a GB, a million requests… */
  price: number;
  service: string;
  /** where it is not like for like */
  note?: string;
}

const THROTTLES = "Azure slows a burstable instance down when its credits run out, instead of charging. If this component is busy all day, choose a larger size.";
const RU = "Request units per read and write are Microsoft's figures for 1 KB items, stretched to our 4 KB reads. Provisioned throughput costs less under steady load.";
const FROM_HA = "Assumes the listed price is per node, so that a standby doubles it.";
const vm = (key: keyof typeof P, name: string): AzureRow => ({ price: HOURS * p(key), service: `Virtual machine ${name}` });

export const AZURE = {
  region: AZURE_JSON.region, readOn: AZURE_JSON.readOn, url: "https://azure.microsoft.com/pricing/calculator/",
  rows: {
    "compute.small": { price: container(1, 2), service: "Container Instances, 1 vCPU, 2 GB" },
    "compute.medium": { price: container(2, 4), service: "Container Instances, 2 vCPU, 4 GB" },
    "compute.large": { price: container(4, 8), service: "Container Instances, 4 vCPU, 8 GB" },
    worker: { price: container(2, 4), service: "Container Instances, 2 vCPU, 4 GB" },
    // the chart's row: 512 MB for 100 ms, so 50,000 GB-seconds per million
    function: { price: p("function.million") + 50_000 * p("function.gb_second"), service: "Functions, consumption plan" },
    "function.gb_second": { price: p("function.gb_second"), service: "Functions, consumption plan" },
    "apigw.tier1": { price: p("api.million"), service: "API Management, consumption plan", note: "API Management does more than the AWS HTTP API and costs more per request." },
    "apigw.tier2": { price: p("api.million"), service: "API Management, consumption plan" },
    "sql.small": { price: HOURS * p("sql.b2s"), service: "PostgreSQL Flexible Server B2s" },
    "sql.medium": { price: HOURS * p("sql.d2"), service: "PostgreSQL Flexible Server D2ds v5" },
    "sql.large": { price: HOURS * p("sql.d4"), service: "PostgreSQL Flexible Server D4ds v5" },
    "sql.replica": { price: HOURS * p("sql.d2"), service: "PostgreSQL Flexible Server D2ds v5, read replica" },
    "sql.storage": { price: p("sql.storage"), service: "PostgreSQL Flexible Server storage" },
    "sql.cpu_credit": { price: 0, service: "Burstable credits", note: THROTTLES },
    "vm.t3.cpu_credit": { price: 0, service: "Burstable credits", note: THROTTLES },
    "vm.t4g.cpu_credit": { price: 0, service: "Burstable credits", note: THROTTLES },
    pooler: { price: 0, service: "PgBouncer, built into Flexible Server" },
    // Microsoft: a 1 KB read costs 1 RU and a 100 KB read 10, so about 1.3 for 4 KB; a 1 KB write costs 5
    "nosql.read": { price: 1.3 * p("nosql.million_ru"), service: "Cosmos DB serverless", note: RU },
    "nosql.write": { price: 5 * p("nosql.million_ru"), service: "Cosmos DB serverless", note: RU },
    "nosql.storage": { price: p("nosql.storage"), service: "Cosmos DB storage" },
    "cache.small": { price: HOURS * p("cache.b3"), service: "Managed Redis B3, 3 GB", note: FROM_HA },
    "cache.medium": { price: HOURS * p("cache.b5"), service: "Managed Redis B5, 6 GB", note: FROM_HA },
    "cache.large": { price: HOURS * p("cache.b10"), service: "Managed Redis B10, 12 GB", note: FROM_HA },
    queue: { price: p("queue.million"), service: "Queue Storage" },
    dlq: { price: p("queue.million"), service: "Queue Storage" },
    pubsub: { price: p("pubsub.million"), service: "Event Grid" },
    stream: { price: HOURS * p("stream.unit_hour"), service: "Event Hubs throughput unit" },
    "stream.put": { price: p("stream.event_million"), service: "Event Hubs events", note: "Event Hubs counts an event for every 64 KB, Kinesis for every 25 KB, so large records cost less there than shown." },
    events: { price: p("pubsub.million"), service: "Event Grid" },
    workflow: { price: p("workflow.thousand"), service: "Logic Apps, built-in actions", note: "Logic Apps steps that call other services cost five times as much or more." },
    "dns.zone": { price: p("dns.zone"), service: "Azure DNS zone" }, "dns.query": { price: p("dns.million"), service: "Azure DNS queries" },
    "nat.base": { price: HOURS * p("nat.hour"), service: "NAT Gateway" }, "nat.data": { price: p("nat.gb"), service: "NAT Gateway data" },
    auth: { price: p("login.user"), service: "Entra External ID", note: "Entra External ID is free for the first 50,000 users, against 10,000 on AWS." },
    email: { price: p("email.thousand"), service: "Communication Services email", note: "Azure also charges $0.12 per GB of email, which is not included." },
    objectstore: { price: p("blob.storage"), service: "Blob Storage, hot, three zones" },
    "objectstore.read": { price: p("blob.read_million"), service: "Blob Storage reads" },
    "objectstore.write": { price: p("blob.write_million"), service: "Blob Storage writes" },
    "alb.hour": { price: p("gateway.hour"), service: "Application Gateway v2" },
    "alb.lcu": { price: p("gateway.unit_hour"), service: "Application Gateway v2 capacity units" },
    "logs.ingest": { price: p("logs.gb"), service: "Azure Monitor Basic Logs", note: "Basic Logs, which charge for each search. Analytics Logs cost $2.30 per GB." },
    "zone.transfer": { price: p("zone.out_gb"), service: "Traffic between zones", note: "It is in Azure's price list, but some Microsoft pages say traffic inside a region is free." },
    "egress.1": { price: p("egress.1"), service: "Bandwidth, first 10 TB" }, "egress.2": { price: p("egress.2"), service: "Bandwidth, next 40 TB" },
    "egress.3": { price: p("egress.3"), service: "Bandwidth, next 100 TB" }, "egress.4": { price: p("egress.4"), service: "Bandwidth, over 150 TB" },
    "cdn.1": { price: p("cdn.1"), service: "Front Door, first 10 TB", note: "Front Door also has a base fee of $35 a month, which is not included." }, "cdn.2": { price: p("cdn.2"), service: "Front Door, next 40 TB" },
    "cdn.3": { price: p("cdn.3"), service: "Front Door, next 100 TB" }, "cdn.4": { price: p("cdn.4"), service: "Front Door, over 150 TB" },
    "vm.t4g.micro": vm("vm.b2pts", "B2pts v2"), "vm.t4g.medium": vm("vm.b2pls", "B2pls v2"), "vm.t4g.large": vm("vm.b2ps", "B2ps v2"), "vm.t4g.xlarge": vm("vm.b4ps", "B4ps v2"),
    "vm.t3.micro": vm("vm.b2ats", "B2ats v2"), "vm.t3.medium": vm("vm.b2als", "B2als v2"), "vm.t3.large": vm("vm.b2as", "B2as v2"), "vm.t3.xlarge": vm("vm.b4as", "B4as v2"),
    "vm.c7g.large": vm("vm.d2pls", "D2pls v6"), "vm.m7g.large": vm("vm.d2ps", "D2ps v6"), "vm.m7g.xlarge": vm("vm.d4ps", "D4ps v6"), "vm.m7g.2xlarge": vm("vm.d8ps", "D8ps v6"),
    "vm.r7g.large": vm("vm.e2ps", "E2ps v6"), "vm.r7g.xlarge": vm("vm.e4ps", "E4ps v6"), "vm.r7g.2xlarge": vm("vm.e8ps", "E8ps v6"),
  } as Record<string, AzureRow>,
};
