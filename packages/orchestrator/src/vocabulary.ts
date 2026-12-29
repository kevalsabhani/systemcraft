// The words an answer may use. A list of forbidden number words always has a gap ("a lakh", "cinquecento"), so the gate
// also asks the opposite question: is this a word it knows? Common English words, the usual cloud terms and the names in
// the component catalogue are known; anything else is refused, whatever it might mean.
import { REGISTRY, SPOKEN_NAMES } from "@systemcraft/knowledge";
import { PACKED_WORDS } from "./words.generated";

/** Words of the trade that a list of common English does not hold. */
const TRADE = `spiky spikey bursts ai aws azure gcp google amazon microsoft api apis app apps async sync ci cd cdn cdns cli cpu cpus vcpu vcpus gpu ram ssd iops db dbs sql nosql mysql postgres postgresql sqlite mariadb
mongodb cassandra scylla dynamodb documentdb cockroachdb redis valkey memcached elasticache aurora rds redshift bigquery snowflake clickhouse opensearch elasticsearch kafka msk rabbitmq sqs sns ses kinesis eventbridge
pubsub lambda lambdas fargate ecs eks ec s kubernetes docker nginx haproxy cloudfront cloudwatch cloudflare akamai route alb nlb elb elbs lb lbs lcu lcus vpc nat iam kms waf https http grpc graphql websocket websockets tcp udp tls ssl dns url urls
json csv xml html id ids ui ux sla slas slo slos sre devops saas paas iaas etl elt olap oltp crud orm cqrs acid cap ttl lru lfu lag dlq fifo idempotent idempotency idempotently serverless autoscale autoscales autoscaled autoscaling autoscaler
scalable scalability unscalable horizontally vertically sharded sharding shard shards reshard resharding failover failovers replicated replicate replicates replicating replication replica replicas standby multi az azs zonal prem hotspot hotspots hot
denormalise denormalised denormalize denormalized denormalisation denormalization schema schemas schemaless relational transactional nontransactional queryable upsert upserts backfill backfills backfilled backfilling refactor refactoring refactored
microservice microservices monolith monolithic middleware backend backends frontend frontends datastore datastores datacentre datacenter datacentres datacenters endpoint endpoints webhook webhooks payload payloads throughput latency latencies uptime downtime
bottleneck bottlenecks bottlenecked headroom overprovision overprovisioned overprovisioning underprovisioned provision provisioned provisioning backpressure backlog backlogs queueing queued dequeue dequeues enqueue enqueues enqueued enqueuing burstable bursty
stateless stateful statefulness egress ingress ingest ingests ingested ingestion cacheable uncached cached caching eviction evictions evict evicts evicted tradeoff tradeoffs lookup lookups readonly rollout rollouts rollback rollbacks runbook runbooks roadmap
geo admin auth authn authz oauth config configs configurable reconfigure reconfigured params param metadata timestamp timestamps runtime runtimes deduplicate deduplicated deduplicates deduplication dedupe dedupes retryable retries tunable tunables tuneable
misconfigured resize resized resizes resizing upsize upsized downsize downsized downsizing upscale downscale resource resources orchestrate orchestrated orchestrates orchestration orchestrator observability telemetry prometheus grafana datadog p
mitigates mitigate mitigated mitigating asynchronous asynchronously synchronous synchronously eventual eventually linearizable serializable atomicity atomically isolation durability quorum changelog io nic nics lossless ops infra infrastructure
checkout checkouts fallback fallbacks workflow workflows analytics signup signups login logins email emails e g ie eg etc vs ok okay max min approx decouple decouples decoupled decoupling prewarm prewarmed warmup proxied poolers pooler pgbouncer
colocate colocated colocation lifecycle namespace namespaces offline online onboarding onboard outage outages overkill parallelise parallelize parallelised parallelized partitioned partitioning granular granularity glacier graviton terraform cloudformation
latencywise smoothen smooths viable workaround workarounds reprocess reprocessed reprocessing multizone interzone unthrottled throttled throttles throttling systemcraft sizer architect advisor feasibility rearchitect rearchitecting multiplier multipliers midi serialise serialises serialised serialising serialize serializes serialized serializing normalise normalised normalize normalized materialise materialised materialized shardable partitionable cutover decommission decommissioned decommissioning`;

function unpack(packed: string): Set<string> {
  const out = new Set<string>();
  let word = "";
  for (const m of packed.matchAll(/([0-9A-Z])([a-z]*)/g)) out.add((word = word.slice(0, parseInt(m[1], 36)) + m[2]));
  return out;
}
const lettersOf = (s: string): string[] => s.toLowerCase().match(/\p{L}+/gu) ?? [];
let known: Set<string> | null = null;
/** The list is large, so it is opened when the first answer is checked. */
const words = (): Set<string> => (known ??= new Set([...unpack(PACKED_WORDS), ...lettersOf(TRADE), ...REGISTRY.flatMap((t) => lettersOf(`${t.id} ${t.label} ${Object.values(t.attributes ?? {}).join(" ")}`)), ...lettersOf(JSON.stringify(SPOKEN_NAMES))]));

const PREFIX = /^(?:un|re|non|pre|sub|over|under|multi|micro|auto|inter|intra|co|de|dis|mis|out|up|down|cross|self|semi|super|anti|post)(?=\p{L}{4})/u;
/** A known word with a usual ending or beginning is known too ("rebalances", "autoscaler"). */
function knows(word: string): boolean {
  if (word.length > 40) return false;
  const w = words();
  const base = (x: string) => w.has(x) || (x.length > 4 && [x.replace(/(?:s|es|d|ed|ing|er|ers|ly)$/, ""), x.replace(/(?:es|ed|ing|er|ers)$/, "e"), x.replace(/(?:ies|ied)$/, "y"), x.replace(/([b-df-hj-np-tv-z])\1(?:ed|ing|er|ers)$/, "$1")].some((y) => y !== x && y.length > 3 && w.has(y)));
  return base(word) || (PREFIX.test(word) && base(word.replace(PREFIX, "")));
}

/** The words of a text that are not known, with their places. `names` are the design's own names, which are allowed whole. */
export function unknownWords(text: string, names: string[] = []): { token: string; index: number }[] {
  let t = text;
  for (const n of [...names].filter((x) => x.trim().length > 1).sort((a, b) => b.length - a.length)) {
    const at = new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu");
    t = t.replace(at, (m) => " ".repeat(m.length));
  }
  // dotted and underscored names ("sql.small", "node.db.cost") are identifiers: the numeral and link rules look at those
  t = t.replace(/(?<![A-Za-z0-9])[A-Za-z0-9]+(?:[._][A-Za-z0-9]+)+/g, (m) => " ".repeat(m.length));
  return [...t.matchAll(/\p{L}[\p{L}\p{M}]*(?:['’]\p{L}+)?/gu)].filter((m) => !knows(m[0].toLowerCase().replace(/['’](?:s|t|re|ve|ll|d|m)$/, "").replace(/['’]/g, "")) && !/^(?:don|doesn|isn|aren|won|wouldn|couldn|shouldn|hasn|haven|hadn|didn|wasn|weren|can)n?['’]t$/i.test(m[0])).map((m) => ({ token: m[0], index: m.index! }));
}
