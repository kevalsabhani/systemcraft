// The AWS export against a stand-in for the AWS CLI whose answers have the shape of AWS's own, then its import and review.
import { describe, expect, it } from "vitest";
import { reviewDesign } from "@systemcraft/engine";
import { exportAws, importAws, isAwsExport, observedFrom, parseMetrics, reviewMarkdown, type RunAws } from "../src";
import { sampleW1 } from "@systemcraft/engine";

const LB = "arn:aws:elasticloadbalancing:us-east-1:111122223333:loadbalancer/app/shop/50dc6c495c0c9188", TG = "arn:aws:elasticloadbalancing:us-east-1:111122223333:targetgroup/web/1";
const Q = "arn:aws:sqs:us-east-1:111122223333:jobs", FN = "arn:aws:lambda:us-east-1:111122223333:function:mailer";
const DAYS = 14, SLOTS = DAYS * 288;
/** every five minutes at `usual`, and the busiest 2% at `busy` */
const series = (usual: number, busy: number) => Array.from({ length: SLOTS }, (_, i) => (i % 50 === 0 ? busy : usual));
const VALUES: Record<string, number[]> = {
  RequestCount: series(100 * 300, 300 * 300), HTTPCode_Target_5XX_Count: series(0, 0), "CPUUtilization:web": series(10, 30), MemoryUtilization: series(20, 25),
  "CPUUtilization:orders": series(40, 92), FreeStorageSpace: series(30 * 2 ** 30, 8 * 2 ** 30), EngineCPUUtilization: series(1, 2), DatabaseMemoryUsagePercentage: series(10, 12), CacheHitRate: series(50, 50),
  Invocations: Array(100).fill(300), Errors: Array(100).fill(30), Duration: series(120, 200), NumberOfMessagesSent: Array(100).fill(300), BucketSizeBytes: [250e9], BytesOutToDestination: [14e9], BytesInFromDestination: [],
};
const answers: Record<string, unknown> = {
  "elbv2 describe-load-balancers": { LoadBalancers: [{ LoadBalancerArn: LB, LoadBalancerName: "shop", Type: "application", DNSName: "Shop-1.us-east-1.elb.amazonaws.com", AvailabilityZones: [{}, {}] }] },
  "elbv2 describe-target-groups": { TargetGroups: [{ TargetGroupArn: TG, LoadBalancerArns: [LB] }] },
  "elbv2 describe-target-health": { TargetHealthDescriptions: [{ Target: { Id: "10.0.0.5" } }] },
  "ecs list-clusters": { clusterArns: ["arn:aws:ecs:us-east-1:111122223333:cluster/main"] },
  "ecs list-services": { serviceArns: ["arn:aws:ecs:us-east-1:111122223333:service/main/web"] },
  "ecs describe-services": { services: [{ serviceName: "web", desiredCount: 6, taskDefinition: "web:3", loadBalancers: [{ targetGroupArn: TG }], networkConfiguration: { awsvpcConfiguration: { securityGroups: ["sg-web"] } } }] },
  "ecs describe-task-definition": { taskDefinition: { cpu: "1024", memory: "2048", containerDefinitions: [{ environment: [{ name: "DB_PASSWORD", value: "hunter2" }] }] } },
  "lambda list-functions": { Functions: [{ FunctionArn: FN, FunctionName: "mailer", MemorySize: 512, Environment: { Variables: { API_KEY: "hunter2" } } }] },
  "lambda list-event-source-mappings": { EventSourceMappings: [{ EventSourceArn: Q, FunctionArn: FN }] },
  "ec2 describe-instances": { Reservations: [] },
  "rds describe-db-instances": { DBInstances: [
    { DBInstanceIdentifier: "orders", DBInstanceClass: "db.m7g.large", Engine: "postgres", MultiAZ: false, AllocatedStorage: 100, BackupRetentionPeriod: 0, PubliclyAccessible: true, StorageEncrypted: false, VpcSecurityGroups: [{ VpcSecurityGroupId: "sg-db" }] },
    { DBInstanceIdentifier: "orders-ro", DBInstanceClass: "db.m7g.large", Engine: "postgres", ReadReplicaSourceDBInstanceIdentifier: "orders" }] },
  "elasticache describe-cache-clusters": { CacheClusters: [{ CacheClusterId: "sess-001", CacheNodeType: "cache.t4g.medium", ReplicationGroupId: "sess", SecurityGroups: [{ SecurityGroupId: "sg-cache" }] }] },
  "elasticache describe-replication-groups": { ReplicationGroups: [{ ReplicationGroupId: "sess", CacheNodeType: "cache.t4g.medium", NodeGroups: [{}], MemberClusters: ["sess-001"], AutomaticFailover: "disabled" }] },
  "sqs list-queues": { QueueUrls: ["https://sqs.us-east-1.amazonaws.com/111122223333/jobs"] },
  "sqs get-queue-attributes": { Attributes: { QueueArn: Q } },
  "s3api list-buckets": { Buckets: [{ Name: "files" }] },
  "s3api get-bucket-versioning": {},
  "ec2 describe-nat-gateways": { NatGateways: [{ NatGatewayId: "nat-1" }] },
  "ec2 describe-security-groups": { SecurityGroups: [{ GroupId: "sg-db", IpPermissions: [{ UserIdGroupPairs: [{ GroupId: "sg-web" }] }] }, { GroupId: "sg-cache", IpPermissions: [{ UserIdGroupPairs: [{ GroupId: "sg-web" }] }] }] },
};
const calls: string[][] = [];
const aws: RunAws = (args) => {
  calls.push(args);
  const cmd = args.slice(0, 2).join(" ");
  if (cmd === "dynamodb list-tables") throw new Error("An error occurred (AccessDeniedException) when calling the ListTables operation: User: arn:aws:iam::111122223333:user/ann is not authorized");
  if (cmd !== "cloudwatch get-metric-data") return (answers[cmd] ?? {}) as Record<string, unknown>;
  const queries = JSON.parse(args[args.indexOf("--metric-data-queries") + 1]) as { Id: string; MetricStat: { Metric: { MetricName: string; Dimensions: { Value: string }[] } } }[];
  return { MetricDataResults: queries.map((q) => { const m = q.MetricStat.Metric, who = m.Dimensions.at(-1)!.Value; return { Id: q.Id, Values: VALUES[`${m.MetricName}:${who}`] ?? VALUES[m.MetricName] ?? [] }; }) };
};
const exported = () => exportAws(aws, { now: new Date("2026-12-23T10:02:00Z"), days: DAYS });

describe("exporting an AWS account", () => {
  const x = exported(), text = JSON.stringify(x);
  it("only lists, describes and reads metrics", () => {
    expect([...new Set(calls.map((c) => c[1]))].filter((v) => !/^(list|describe|get)-/.test(v))).toEqual([]);
    expect(calls.some((c) => /secret|ssm|get-object|scan|query$/.test(c.join(" ").replace("--metric-data-queries", "")))).toBe(false);
  });
  it("keeps no environment variables", () => { expect(text).not.toMatch(/hunter2|PASSWORD|API_KEY/); });
  it("says what it could not read, without the account's user names", () => { expect(x.missing).toEqual(["Tables: your role may not read this"]); expect(text).not.toContain("user/ann"); });
  it("sums measurements up", () => {
    expect(x.measured[`lb:${LB}`]).toMatchObject({ rps: { avg: 104, p99: 300, max: 300 }, errorsPct: 0 }); // 98% × 100 + 2% × 300 = 104
    expect(x.measured["service:main/web"]).toMatchObject({ cpu: { p99: 30, max: 30 }, memory: { p99: 25 } });
    // 100 of 4,032 periods had calls: 1 a second then, and none in the others
    expect(x.measured["function:mailer"]).toMatchObject({ errorsPct: 10, rps: { max: 1, avg: 0.0248 } });
    expect(x.measured["database:orders"].freeStoragePct).toBe(8);
    expect(x.buckets[0].storageGb).toBe(250);
    expect(x.natGateways[0].gbMonth).toBeCloseTo(30.42, 2); // 14 GB in 14 days
  });
  it("stops at once when there is no login", () => {
    expect(() => exportAws(() => { throw new Error("Unable to locate credentials. You can configure credentials by running \"aws configure\"."); }, { now: new Date(0), days: 1 })).toThrow("Unable to locate credentials");
  });
});

describe("importing the export", () => {
  const text = JSON.stringify(exported()), r = importAws(text);
  const id = (key: string) => r.sources[key], node = (key: string) => r.architecture.nodes.find((n) => n.id === id(key))!;
  const web = "service:main/web", db = "database:orders";
  it("is told apart from a design and from other JSON", () => {
    expect(isAwsExport(text)).toBe(true); expect(isAwsExport(JSON.stringify(sampleW1()))).toBe(false);
    for (const bad of ["{}", "nope", "[]", "null"]) expect(() => importAws(bad)).toThrow("export-aws");
  });
  it("draws the parts with their sizes, and the connections AWS records", () => {
    expect(node(web)).toMatchObject({ type: "compute", tier: { instanceSize: "compute.small", replicas: 6 } });
    expect(node(db)).toMatchObject({ type: "relational_db", tier: { instanceSize: "sql.medium", replicas: 2 }, config: { multiAZ: false, storageGb: 100 } });
    expect(node("cache:sess").config.cacheHitRatio).toBe(0.5);
    const pairs = r.architecture.edges.map((e) => `${e.from}>${e.to}`);
    for (const [a, b] of [[`lb:${LB}`, web], [web, db], [web, "cache:sess"], [`queue:${Q}`, "function:mailer"]]) expect(pairs).toContain(`${id(a)}>${id(b)}`);
    expect(r.architecture.lineItems).toEqual([{ priceId: "nat.base", quantity: 1 }, { priceId: "nat.data", quantity: 30 }]);
  });
  it("finds what is wrong with it, most serious first", () => {
    const v = reviewDesign(r.architecture, r.observed), ids = v.findings.map((f) => f.id);
    // the load balancer's 104 and the queue's 0.02 a second; at the 99th percentile 300 and 1
    expect(v.architecture.workload).toMatchObject({ rps: 104, peakMultiplier: 2.89 });
    expect(v.result.nodes.find((n) => n.nodeId === id(`lb:${LB}`))!.totalRps.value).toBeCloseTo(300.6, 0);
    for (const want of [`backups:${id(db)}`, `exposed:${id(db)}`, `storage:${id(db)}`, `errors:${id("function:mailer")}`, `single:${id("cache:sess")}`, `dead_letters:${id(`queue:${Q}`)}`, `hit_rate:${id("cache:sess")}`, `versioning:${id("bucket:files")}`, `oversized:${id(web)}`, `overloaded:${id(db)}`]) expect(ids).toContain(want);
    const rank = { high: 0, medium: 1, low: 2 };
    expect(v.findings.map((f) => rank[f.severity])).toEqual([...v.findings.map((f) => rank[f.severity])].sort());
    // six copies at 30% are 180% of one: three stay at 60% each, but four are needed to lose one and stay under 70%
    expect(v.findings.find((f) => f.id === `oversized:${id(web)}`)!.fix!.mutations).toEqual([{ kind: "set_replicas", node: id(web), replicas: 4 }]);
    // six copies at 30% busy: the engine shows 30% for them, and their capacity follows from it
    expect(v.result.nodes.find((n) => n.nodeId === id(web))!.utilisation!.value).toBeCloseTo(30, 0);
    const md = reviewMarkdown(v);
    expect(md).toContain("orders is not backed up"); expect(md).toMatch(/^\| high \|/m);
  });
});

describe("metrics for a review", () => {
  it("reads memory, hit rate and errors beside rps, cpu and latency", () => {
    const m = parseMetrics("time,node,metric,value\n0,cache1,hit_rate,40\n60,cache1,hit_rate,60\n0,api1,memory,70\n0,api1,errors,2\n0,api1,rpm,600");
    expect(observedFrom(sampleW1(), m)).toMatchObject({ cache1: { hitRatePct: 50 }, api1: { memory: { max: 70 }, errorsPct: 2, rps: { avg: 10 } } });
    expect(() => observedFrom(sampleW1(), parseMetrics("time,node,metric,value\n0,nope,cpu,1"))).toThrow("Not in the design: nope");
  });
});
