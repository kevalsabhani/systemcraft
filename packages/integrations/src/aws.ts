// A running AWS account to a design. `exportAws` lists and describes what is there through the person's own AWS CLI and
// keeps two weeks of metrics as three figures each; `importAws` turns that file into a design with its measurements.
// The export keeps only the fields below: no environment variables, tags other than the name, addresses or stored data.
import type { NodeConfig } from "@systemcraft/shared";
import { getType } from "@systemcraft/knowledge";
import { statOf, type Observed, type PartObserved, type Stat } from "@systemcraft/engine";
import { Draft, ImportError, type ImportResult } from "./draft";
import { cache, database, machine, machineConfig } from "./terraform";

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type RunAws = (args: string[]) => Obj;

export interface AwsExport {
  systemcraftExport: 1; takenOn: string; days: number;
  loadBalancers: { arn: string; name: string; type: string; dns: string; zones: number }[];
  services: { name: string; cluster: string; desired: number; cpu: number | null; arm: boolean; balancers: string[]; groups: string[] }[];
  functions: { arn: string; name: string; memory: number; groups: string[] }[];
  eventSources: { from: string; to: string }[];
  machines: { name: string; type: string; count: number; groups: string[]; ids: string[]; balancers: string[] }[];
  databases: { name: string; type: string; multiAz: boolean; storageGb: number; aurora: boolean; copies: number; backupDays: number; public: boolean; encrypted: boolean; groups: string[] }[];
  caches: { name: string; type: string; shards: number; standby: boolean; nodes: string[]; groups: string[] }[];
  tables: { name: string; provisioned: boolean; storageGb: number }[];
  queues: { arn: string; name: string; deadLetters: string | null }[];
  topics: { arn: string; name: string; to: string[] }[];
  streams: { arn: string; name: string; shards: number }[];
  buckets: { name: string; versioning: boolean | null; storageGb: number | null }[];
  distributions: { name: string; origins: string[] }[];
  apis: { id: string; name: string; websocket: boolean; targets: string[] }[];
  natGateways: { id: string; gbMonth: number | null }[];
  /** security group → the groups it accepts traffic from */
  accepts: Record<string, string[]>;
  /** "<kind>:<name>" → its measurements */
  measured: Record<string, PartObserved>;
  /** what could not be read, and why */
  missing: string[];
}

const PERIOD = 300, MAX_EACH = 60, QUERIES = 100;
const list = (x: unknown): Obj[] => (Array.isArray(x) ? x : []);
const last = (arn: string) => arn.split(/[:/]/).pop() ?? arn;
const gb = (bytes: unknown) => (Number.isFinite(Number(bytes)) ? Math.max(1, Math.round(Number(bytes) / 1e9)) : 1);

export function exportAws(run: RunAws, o: { now: Date; days: number; log?: (s: string) => void }): AwsExport {
  const missing: string[] = [];
  const denied = new Set<string>();
  const ask = (what: string, args: string[]): Obj | null => {
    try { return run(args) ?? {}; }
    catch (e) {
      const m = (e as Error).message;
      // nothing works without the CLI or a login, so stop at once instead of listing 20 failures
      if (/not installed|Unable to locate credentials|ExpiredToken|token.*expired|must specify a region|InvalidClientTokenId|could not be found/i.test(m)) throw new ImportError(m);
      if (!denied.has(what)) { denied.add(what); missing.push(`${what}: ${/AccessDenied|not authorized/i.test(m) ? "your role may not read this" : m.slice(0, 160)}`); }
      return null;
    }
  };
  const some = <T>(what: string, xs: T[]): T[] => { if (xs.length > MAX_EACH) missing.push(`${what}: ${xs.length} found, the first ${MAX_EACH} are kept`); return xs.slice(0, MAX_EACH); };
  const log = o.log ?? (() => undefined);
  const x: AwsExport = { systemcraftExport: 1, takenOn: o.now.toISOString().slice(0, 10), days: o.days, loadBalancers: [], services: [], functions: [], eventSources: [], machines: [], databases: [], caches: [], tables: [], queues: [], topics: [], streams: [], buckets: [], distributions: [], apis: [], natGateways: [], accepts: {}, measured: {}, missing };

  log("Load balancers and services…");
  for (const l of some("Load balancers", list(ask("Load balancers", ["elbv2", "describe-load-balancers"])?.LoadBalancers))) x.loadBalancers.push({ arn: l.LoadBalancerArn, name: l.LoadBalancerName, type: l.Type, dns: String(l.DNSName ?? "").toLowerCase(), zones: list(l.AvailabilityZones).length });
  const behind = new Map<string, string[]>(); // target group → its load balancers
  for (const t of list(ask("Target groups", ["elbv2", "describe-target-groups"])?.TargetGroups)) behind.set(t.TargetGroupArn, list(t.LoadBalancerArns) as unknown as string[]);
  const usedBy = new Map<string, string[]>(); // machine → the load balancers that send to it
  for (const [arn, lbs] of [...behind].slice(0, MAX_EACH)) if (lbs.length) for (const h of list(ask("Target health", ["elbv2", "describe-target-health", "--target-group-arn", arn])?.TargetHealthDescriptions)) { const id = String(h.Target?.Id ?? ""); if (id.startsWith("i-")) usedBy.set(id, [...new Set([...(usedBy.get(id) ?? []), ...lbs])]); }

  for (const cluster of (ask("Clusters", ["ecs", "list-clusters"])?.clusterArns ?? []) as string[]) {
    const arns = ((ask("Services", ["ecs", "list-services", "--cluster", cluster])?.serviceArns ?? []) as string[]).slice(0, MAX_EACH);
    for (let i = 0; i < arns.length; i += 10) for (const s of list(ask("Services", ["ecs", "describe-services", "--cluster", cluster, "--services", ...arns.slice(i, i + 10)])?.services)) {
      // only the size is read from the task definition; its environment is not kept
      const task = ask("Task definitions", ["ecs", "describe-task-definition", "--task-definition", s.taskDefinition])?.taskDefinition;
      const units = Number(task?.cpu ?? list(task?.containerDefinitions).reduce((n, c) => n + (Number(c.cpu) || 0), 0));
      x.services.push({ name: s.serviceName, cluster: last(cluster), desired: s.desiredCount ?? 1, cpu: units > 0 ? units / 1024 : null, arm: task?.runtimePlatform?.cpuArchitecture === "ARM64", balancers: [...new Set(list(s.loadBalancers).flatMap((l) => behind.get(l.targetGroupArn) ?? []))], groups: s.networkConfiguration?.awsvpcConfiguration?.securityGroups ?? [] });
    }
  }
  log("Functions, machines and data stores…");
  for (const f of some("Functions", list(ask("Functions", ["lambda", "list-functions"])?.Functions))) x.functions.push({ arn: f.FunctionArn, name: f.FunctionName, memory: f.MemorySize, groups: f.VpcConfig?.SecurityGroupIds ?? [] });
  for (const m of list(ask("Event sources", ["lambda", "list-event-source-mappings"])?.EventSourceMappings)) if (m.EventSourceArn) x.eventSources.push({ from: m.EventSourceArn, to: m.FunctionArn });
  const groups = new Map<string, AwsExport["machines"][number]>();
  for (const m of list(ask("Machines", ["ec2", "describe-instances", "--filters", "Name=instance-state-name,Values=running"])?.Reservations).flatMap((r) => list(r.Instances))) {
    const tag = (k: string) => list(m.Tags).find((t) => t.Key === k)?.Value as string | undefined;
    if (tag("aws:ecs:clusterName") || tag("eks:cluster-name")) continue; // hosts of containers, not parts of their own
    const name = tag("aws:autoscaling:groupName") ?? tag("Name") ?? m.InstanceId, key = `${name} ${m.InstanceType}`;
    const g: AwsExport["machines"][number] = groups.get(key) ?? { name, type: m.InstanceType, count: 0, groups: list(m.SecurityGroups).map((s) => s.GroupId as string), ids: [], balancers: [] };
    g.count++; g.ids.push(m.InstanceId); g.balancers = [...new Set([...g.balancers, ...(usedBy.get(m.InstanceId) ?? [])])]; groups.set(key, g);
  }
  x.machines = some("Machines", [...groups.values()]);
  const instances = list(ask("Databases", ["rds", "describe-db-instances"])?.DBInstances).filter((d) => !/docdb|neptune/.test(d.Engine));
  const clusters = new Set<string>();
  for (const d of some("Databases", instances)) {
    if (d.ReadReplicaSourceDBInstanceIdentifier) continue;
    const c = d.DBClusterIdentifier as string | undefined;
    if (c && clusters.has(c)) continue;
    if (c) clusters.add(c);
    const copies = c ? instances.filter((i) => i.DBClusterIdentifier === c).length : 1 + instances.filter((i) => i.ReadReplicaSourceDBInstanceIdentifier === d.DBInstanceIdentifier).length;
    x.databases.push({ name: d.DBInstanceIdentifier, type: d.DBInstanceClass, multiAz: !!d.MultiAZ, storageGb: c ? 100 : d.AllocatedStorage, aurora: /aurora/.test(d.Engine), copies, backupDays: d.BackupRetentionPeriod ?? 0, public: !!d.PubliclyAccessible, encrypted: !!d.StorageEncrypted, groups: list(d.VpcSecurityGroups).map((s) => s.VpcSecurityGroupId as string) });
  }
  const nodes = list(ask("Caches", ["elasticache", "describe-cache-clusters"])?.CacheClusters);
  const alone = nodes.filter((n) => !n.ReplicationGroupId).map((n) => ({ ReplicationGroupId: n.CacheClusterId, MemberClusters: [n.CacheClusterId], CacheNodeType: n.CacheNodeType, NodeGroups: [{}], AutomaticFailover: "disabled" }));
  for (const g of some("Caches", [...list(ask("Caches", ["elasticache", "describe-replication-groups"])?.ReplicationGroups), ...alone])) {
    const members = (g.MemberClusters ?? []) as string[];
    x.caches.push({ name: g.ReplicationGroupId, type: g.CacheNodeType ?? "", shards: Math.max(1, list(g.NodeGroups).length), standby: g.AutomaticFailover === "enabled", nodes: members, groups: [...new Set(nodes.filter((n) => members.includes(n.CacheClusterId)).flatMap((n) => list(n.SecurityGroups).map((s) => s.SecurityGroupId as string)))] });
  }
  for (const t of some("Tables", (ask("Tables", ["dynamodb", "list-tables"])?.TableNames ?? []) as string[])) { const d = ask("Tables", ["dynamodb", "describe-table", "--table-name", t])?.Table; if (d) x.tables.push({ name: t, provisioned: d.BillingModeSummary?.BillingMode !== "PAY_PER_REQUEST", storageGb: gb(d.TableSizeBytes) }); }

  log("Queues, storage and entry points…");
  for (const url of some("Queues", (ask("Queues", ["sqs", "list-queues"])?.QueueUrls ?? []) as string[])) {
    const a = ask("Queues", ["sqs", "get-queue-attributes", "--queue-url", url, "--attribute-names", "QueueArn", "RedrivePolicy"])?.Attributes;
    if (!a) continue;
    let dead: string | null = null; try { dead = a.RedrivePolicy ? JSON.parse(a.RedrivePolicy).deadLetterTargetArn ?? null : null; } catch { /* not readable: treated as none */ }
    x.queues.push({ arn: a.QueueArn, name: last(url), deadLetters: dead });
  }
  const subs = list(ask("Topics", ["sns", "list-subscriptions"])?.Subscriptions);
  for (const t of some("Topics", list(ask("Topics", ["sns", "list-topics"])?.Topics))) x.topics.push({ arn: t.TopicArn, name: last(t.TopicArn), to: subs.filter((s) => s.TopicArn === t.TopicArn && /^(sqs|lambda)$/.test(s.Protocol)).map((s) => s.Endpoint as string) });
  for (const n of some("Streams", (ask("Streams", ["kinesis", "list-streams"])?.StreamNames ?? []) as string[])) { const s = ask("Streams", ["kinesis", "describe-stream-summary", "--stream-name", n])?.StreamDescriptionSummary; if (s) x.streams.push({ arn: s.StreamARN, name: n, shards: s.OpenShardCount ?? 1 }); }
  for (const b of some("Buckets", list(ask("Buckets", ["s3api", "list-buckets"])?.Buckets))) { const v = ask("Bucket versioning", ["s3api", "get-bucket-versioning", "--bucket", b.Name]); x.buckets.push({ name: b.Name, versioning: v === null ? null : v.Status === "Enabled", storageGb: null }); }
  for (const d of some("CDN distributions", list(ask("CDN distributions", ["cloudfront", "list-distributions"])?.DistributionList?.Items))) x.distributions.push({ name: d.Comment || d.Id, origins: list(d.Origins?.Items).map((i) => String(i.DomainName).toLowerCase()) });
  for (const a of some("APIs", list(ask("APIs", ["apigatewayv2", "get-apis"])?.Items))) x.apis.push({ id: a.ApiId, name: a.Name, websocket: a.ProtocolType === "WEBSOCKET", targets: list(ask("API integrations", ["apigatewayv2", "get-integrations", "--api-id", a.ApiId])?.Items).map((i) => String(i.IntegrationUri ?? "")).filter(Boolean) });
  for (const n of list(ask("NAT gateways", ["ec2", "describe-nat-gateways", "--filter", "Name=state,Values=available"])?.NatGateways)) x.natGateways.push({ id: n.NatGatewayId, gbMonth: null });
  const wanted = [...new Set([...x.databases, ...x.caches].flatMap((d) => d.groups))];
  if (wanted.length) for (const g of list(ask("Security groups", ["ec2", "describe-security-groups", "--group-ids", ...wanted])?.SecurityGroups)) x.accepts[g.GroupId] = [...new Set(list(g.IpPermissions).flatMap((p) => list(p.UserIdGroupPairs).map((u) => u.GroupId as string)))];

  log("Metrics…");
  // each: the part, what the figure becomes, and one CloudWatch series
  type Q = { key: string; as: "rps" | "cpu" | "memory" | "latency" | "hit" | "errors" | "requests" | "free" | "size" | "nat"; ns: string; metric: string; stat: string; dims: Record<string, string>; total?: number };
  const q: Q[] = [];
  for (const l of x.loadBalancers) if (l.type === "application") {
    const d = { LoadBalancer: l.arn.split(":loadbalancer/")[1] ?? l.name };
    q.push({ key: `lb:${l.arn}`, as: "rps", ns: "AWS/ApplicationELB", metric: "RequestCount", stat: "Sum", dims: d }, { key: `lb:${l.arn}`, as: "errors", ns: "AWS/ApplicationELB", metric: "HTTPCode_Target_5XX_Count", stat: "Sum", dims: d });
  }
  for (const s of x.services) for (const [as, metric] of [["cpu", "CPUUtilization"], ["memory", "MemoryUtilization"]] as const) q.push({ key: `service:${s.cluster}/${s.name}`, as, ns: "AWS/ECS", metric, stat: "Average", dims: { ClusterName: s.cluster, ServiceName: s.name } });
  for (const f of x.functions) for (const [as, metric, stat] of [["rps", "Invocations", "Sum"], ["errors", "Errors", "Sum"], ["latency", "Duration", "Average"]] as const) q.push({ key: `function:${f.name}`, as, ns: "AWS/Lambda", metric, stat, dims: { FunctionName: f.name } });
  for (const m of x.machines) for (const id of m.ids.slice(0, 10)) q.push({ key: `machine:${m.name} ${m.type}`, as: "cpu", ns: "AWS/EC2", metric: "CPUUtilization", stat: "Average", dims: { InstanceId: id } });
  for (const d of x.databases) { const dims = { DBInstanceIdentifier: d.name }; q.push({ key: `database:${d.name}`, as: "cpu", ns: "AWS/RDS", metric: "CPUUtilization", stat: "Average", dims }); if (!d.aurora) q.push({ key: `database:${d.name}`, as: "free", ns: "AWS/RDS", metric: "FreeStorageSpace", stat: "Minimum", dims, total: d.storageGb * 2 ** 30 }); }
  for (const c of x.caches) for (const id of c.nodes.slice(0, 10)) for (const [as, metric] of [["cpu", "EngineCPUUtilization"], ["memory", "DatabaseMemoryUsagePercentage"], ["hit", "CacheHitRate"]] as const) q.push({ key: `cache:${c.name}`, as, ns: "AWS/ElastiCache", metric, stat: "Average", dims: { CacheClusterId: id } });
  for (const u of x.queues) q.push({ key: `queue:${u.arn}`, as: "rps", ns: "AWS/SQS", metric: "NumberOfMessagesSent", stat: "Sum", dims: { QueueName: u.name } });
  for (const s of x.streams) q.push({ key: `stream:${s.arn}`, as: "rps", ns: "AWS/Kinesis", metric: "IncomingRecords", stat: "Sum", dims: { StreamName: s.name } });
  for (const a of x.apis) if (!a.websocket) q.push({ key: `api:${a.id}`, as: "rps", ns: "AWS/ApiGateway", metric: "Count", stat: "Sum", dims: { ApiId: a.id } });
  for (const b of x.buckets) q.push({ key: `bucket:${b.name}`, as: "size", ns: "AWS/S3", metric: "BucketSizeBytes", stat: "Average", dims: { BucketName: b.name, StorageType: "StandardStorage" } });
  for (const n of x.natGateways) for (const metric of ["BytesOutToDestination", "BytesInFromDestination"]) q.push({ key: `nat:${n.id}`, as: "nat", ns: "AWS/NATGateway", metric, stat: "Sum", dims: { NatGatewayId: n.id } });

  const end = new Date(Math.floor(o.now.getTime() / (PERIOD * 1000)) * PERIOD * 1000), start = new Date(end.getTime() - o.days * 86_400_000), slots = (o.days * 86_400) / PERIOD;
  const got = new Map<string, number[]>(); // part and figure → every value, from all its copies
  for (let i = 0; i < q.length; i += QUERIES) {
    const part = q.slice(i, i + QUERIES);
    const r = ask("Metrics", ["cloudwatch", "get-metric-data", "--start-time", start.toISOString(), "--end-time", end.toISOString(), "--metric-data-queries",
      JSON.stringify(part.map((m, k) => ({ Id: `q${k}`, MetricStat: { Metric: { Namespace: m.ns, MetricName: m.metric, Dimensions: Object.entries(m.dims).map(([Name, Value]) => ({ Name, Value })) }, Period: m.as === "size" ? 86_400 : PERIOD, Stat: m.stat } })))]);
    // the CLI joins the pages, and a long series can come back as several results with one id
    for (const d of list(r?.MetricDataResults)) { const m = part[Number(String(d.Id).slice(1))]; if (!m) continue; const k = `${m.key}\n${m.as}`, all = got.get(k) ?? []; for (const v of list(d.Values) as unknown as number[]) all.push(v); got.set(k, all); }
  }
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const round = (s: Stat | undefined) => s && { avg: Number(s.avg.toPrecision(4)), p99: Number(s.p99.toPrecision(4)), max: Number(s.max.toPrecision(4)) };
  for (const key of new Set(q.map((m) => m.key))) {
    const of = (as: Q["as"]) => got.get(`${key}\n${as}`) ?? [], p: PartObserved = {};
    const asks = (as: Q["as"]) => q.some((m) => m.key === key && m.as === as) && got.size > 0;
    if (asks("rps")) {
      // CloudWatch leaves out periods with no requests: they count as zero
      const v = of("rps"), full = [...v, ...Array<number>(Math.max(0, slots - v.length)).fill(0)].map((n) => n / PERIOD);
      p.rps = round(statOf(full));
      if (sum(v) > 0 && asks("errors")) p.errorsPct = Number(((100 * sum(of("errors"))) / sum(v)).toPrecision(3));
    }
    if (of("cpu").length) p.cpu = round(statOf(of("cpu")));
    if (of("memory").length) p.memory = round(statOf(of("memory")));
    if (of("latency").length) p.latency = round(statOf(of("latency")));
    if (of("hit").length) p.hitRatePct = Number((sum(of("hit")) / of("hit").length).toPrecision(3));
    const total = q.find((m) => m.key === key && m.as === "free")?.total;
    if (of("free").length && total) p.freeStoragePct = Number(((100 * of("free").reduce((a, b) => Math.min(a, b), Infinity)) / total).toPrecision(3));
    if (key.startsWith("bucket:") && of("size").length) x.buckets.find((b) => `bucket:${b.name}` === key)!.storageGb = gb(statOf(of("size"))!.max);
    if (key.startsWith("nat:") && of("nat").length) x.natGateways.find((n) => `nat:${n.id}` === key)!.gbMonth = Number(((sum(of("nat")) / 1e9) * (730 / 24 / o.days)).toPrecision(4));
    if (Object.keys(p).length) x.measured[key] = p;
  }
  log(`${q.length} metrics read.${missing.length ? ` Not read: ${missing.join("; ")}.` : ""}`);
  return x;
}

export function isAwsExport(text: string): boolean { return /"systemcraftExport"\s*:/.test(text.slice(0, 2_000)); }

export function importAws(input: string): ImportResult {
  let x: AwsExport;
  try { x = JSON.parse(input); } catch { throw new ImportError("This is not JSON. Make the file with: systemcraft export-aws -o aws.json"); }
  if (x?.systemcraftExport !== 1) throw new ImportError("This is not an AWS export. Make the file with: systemcraft export-aws -o aws.json");
  const all = <K extends keyof AwsExport>(k: K): Obj[] => list(x[k]);
  const d = new Draft();
  const measured = (x.measured && typeof x.measured === "object" ? x.measured : {}) as Observed, facts: Observed = {};
  const put = (key: string, type: string, label: string, size: string | undefined, replicas: number, config: NodeConfig = {}, seen: PartObserved = {}) => { d.add(key, type, String(label), size, replicas, config); facts[key] = { ...measured[key], ...seen }; };

  for (const b of all("distributions")) put(`cdn:${b.name}`, "cdn", b.name, undefined, 1);
  for (const a of all("apis")) put(`api:${a.id}`, a.websocket ? "websocket" : "api_gateway", a.name, undefined, 1);
  for (const l of all("loadBalancers")) { if (l.type !== "application") d.note("assumed", `${l.name} is a ${l.type} load balancer, drawn and priced as an application one.`); put(`lb:${l.arn}`, "load_balancer", l.name, "lb.small", 1); }
  for (const s of all("services")) {
    const key = `service:${s.cluster}/${s.name}`;
    if (!(s.desired > 0)) { d.note("ignored", `${s.name} runs no replicas.`); continue; }
    if (s.cpu === null) d.note("assumed", `${s.name}: its CPU could not be read, so it is drawn with 1 vCPU.`);
    put(key, "compute", s.name, d.computeSize(s.cpu ?? 1, s.name), s.desired);
    if (s.arm) d.note("assumed", `${s.name} runs on ARM, which costs 20% less than the price used here.`);
  }
  for (const f of all("functions")) put(`function:${f.name}`, "serverless", f.name, undefined, 1);
  for (const m of all("machines")) { const [type, size] = machine(d, m.name, m.type); put(`machine:${m.name} ${m.type}`, type, m.name, size, m.count, machineConfig(m.type)); }
  for (const b of all("databases")) {
    if (b.aurora) d.note("assumed", `${b.name} is an Aurora cluster, priced here as RDS. Aurora's storage and requests are billed differently.`);
    put(`database:${b.name}`, "relational_db", b.name, database(d, b.name, b.type), b.copies, { storageGb: b.storageGb, multiAZ: !!b.multiAz }, { backupDays: b.backupDays, publicAccess: b.public, encrypted: b.encrypted });
  }
  for (const c of all("caches")) put(`cache:${c.name}`, "memory_cache", c.name, cache(d, c.name, c.type), c.shards, { multiAZ: !!c.standby, ...(measured[`cache:${c.name}`]?.hitRatePct !== undefined ? { cacheHitRatio: Math.min(1, measured[`cache:${c.name}`].hitRatePct! / 100) } : {}) });
  for (const t of all("tables")) { if (t.provisioned) d.note("assumed", `${t.name} uses provisioned capacity, priced here as on-demand.`); put(`table:${t.name}`, "nosql_db", t.name, undefined, 1, { storageGb: t.storageGb }); }
  const dead = new Set(all("queues").map((q) => q.deadLetters).filter(Boolean));
  for (const q of all("queues")) if (!dead.has(q.arn)) put(`queue:${q.arn}`, "message_queue", q.name, undefined, 1, q.deadLetters ? { hasDLQ: true } : {});
  for (const t of all("topics")) put(`topic:${t.arn}`, "pubsub", t.name, undefined, 1);
  for (const s of all("streams")) put(`stream:${s.arn}`, "data_stream", s.name, undefined, s.shards);
  for (const b of all("buckets")) { if (b.storageGb === null) d.note("assumed", `${b.name} holds 100 GB.`); put(`bucket:${b.name}`, "object_storage", b.name, undefined, 1, { storageGb: b.storageGb ?? 100 }, b.versioning === null ? {} : { versioning: !!b.versioning }); }

  // connections: only what AWS itself records
  const keyOf = (arn: string): string => {
    for (const [k, id] of [["lb", "loadBalancers"], ["queue", "queues"], ["topic", "topics"], ["stream", "streams"]] as const) if (all(id).some((r) => r.arn === arn)) return `${k}:${arn}`;
    const fn = all("functions").find((f) => arn === f.arn || arn.startsWith(`${f.arn}:`) || arn.includes(`${f.arn}/`));
    return fn ? `function:${fn.name}` : "";
  };
  for (const b of all("distributions")) for (const o of b.origins ?? []) {
    const lb = all("loadBalancers").find((l) => l.dns === o), bucket = all("buckets").find((k) => o.startsWith(`${k.name}.s3`)), api = all("apis").find((a) => o.startsWith(`${a.id}.`));
    d.link(`cdn:${b.name}`, lb ? `lb:${lb.arn}` : bucket ? `bucket:${bucket.name}` : api ? `api:${api.id}` : "");
  }
  for (const a of all("apis")) for (const t of a.targets ?? []) d.link(`api:${a.id}`, keyOf(t));
  const callers: [string, string[]][] = [];
  for (const s of all("services")) { const k = `service:${s.cluster}/${s.name}`; callers.push([k, s.groups ?? []]); for (const l of s.balancers ?? []) d.link(`lb:${l}`, k); }
  for (const m of all("machines")) { const k = `machine:${m.name} ${m.type}`; callers.push([k, m.groups ?? []]); for (const l of m.balancers ?? []) d.link(`lb:${l}`, k); }
  for (const f of all("functions")) callers.push([`function:${f.name}`, f.groups ?? []]);
  for (const e of all("eventSources")) d.link(keyOf(e.from), keyOf(e.to));
  for (const t of all("topics")) for (const to of t.to ?? []) d.link(`topic:${t.arn}`, keyOf(to));
  const accepts = (x.accepts ?? {}) as Record<string, string[]>;
  let inferred = 0;
  for (const [kind, id] of [["database", "databases"], ["cache", "caches"]] as const) for (const s of all(id)) for (const [caller, groups] of callers) {
    if ((s.groups ?? []).some((g: string) => (accepts[g] ?? []).some((from) => groups.includes(from)))) { d.link(caller, `${kind}:${s.name}`); inferred++; }
  }
  if (inferred) d.note("assumed", "Connections to databases and caches come from their security groups: who may connect, which is not always who does.");
  d.note("assumed", "AWS does not record which service calls another, a table, a bucket or a queue. Draw those connections, as unconnected components carry no load.");
  for (const m of list(x.missing) as unknown as string[]) d.note("ignored", `Not read: ${m}.`);

  const nat = all("natGateways"), through = nat.reduce((s, n) => s + (n.gbMonth ?? 0), 0);
  if (nat.length) {
    d.extra("nat.base", nat.length);
    if (through > 0) d.extra("nat.data", Math.round(through));
    d.note("found", `${nat.length} NAT gateway${nat.length > 1 ? "s" : ""}, added to the bill as extra lines.`);
  }
  d.note("ignored", "The export reads the services listed in the guide only. Public IP addresses, encryption keys, secrets, alarms, interface endpoints, disks and any other service in the account are billed by AWS and not in this total.");

  const r = d.finish("Imported from AWS", "AWS export");
  r.architecture.workload.peakProvisioning = "always";
  r.notes.push({ level: "assumed", text: "Every replica found is billed all month. If a service scales with its traffic, set the workload to bill extra replicas only during peaks." });
  r.observed = Object.fromEntries(Object.entries(r.sources).filter(([key]) => facts[key] && Object.keys(facts[key]).length).map(([key, id]) => [id, facts[key]]));
  for (const n of r.architecture.nodes) if (!getType(n.type)) throw new ImportError(`Unknown component ${n.type}`);
  return r;
}
