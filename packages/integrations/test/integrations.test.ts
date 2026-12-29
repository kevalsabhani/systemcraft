// Importers, calibration, bill comparison and the build check. Expected values are worked out by hand here.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runEngine, sampleW1 } from "@systemcraft/engine";
import { calibrate, checkDesign, compareBill, compareWithMetrics, importCompose, importTerraform, parseMetrics, type ImportResult } from "../src";
import { main } from "../src/cli";

const ref = (...r: string[]) => ({ references: r });
const links = (r: ImportResult) => { const name = Object.fromEntries(Object.entries(r.sources).map(([k, v]) => [v, k])); return r.architecture.edges.map((e) => `${name[e.from]} > ${name[e.to]} ${e.traffic}${e.mode === "async" ? " async" : ""}`).sort(); };
const part = (r: ImportResult, source: string) => r.architecture.nodes.find((n) => n.id === r.sources[source])!;

/** An ECS service behind a load balancer in a module, with a cache, a database passed in, a queue and a function. */
const plan = () => {
  const res = (address: string, values = {}, mode = "managed") => { const p = address.replace(/\[.*$/, "").split("."); return { address, mode, type: p.at(-2), name: p.at(-1), values }; };
  return {
    format_version: "1.2",
    planned_values: { root_module: {
      resources: [
        res("aws_db_instance.main", { identifier: "orders", instance_class: "db.m7g.large", allocated_storage: 200, multi_az: true }),
        res("aws_db_instance.replica", { identifier: "orders-ro", instance_class: "db.m7g.large", replicate_source_db: "orders" }),
        res("aws_elasticache_replication_group.cache", { node_type: "cache.t4g.medium", num_cache_clusters: 2 }),
        res("aws_sqs_queue.jobs", { name: "jobs" }), res("aws_sqs_queue.jobs_dlq", { name: "jobs-dlq" }),
        res("aws_lambda_function.mailer", { function_name: "mailer", memory_size: 512 }), res("aws_lambda_event_source_mapping.jobs"),
        res("aws_s3_bucket.files[\"in\"]", { bucket: "files-in" }), res("aws_s3_bucket.files[\"out\"]", { bucket: "files-out" }),
        res("aws_security_group.all"), res("aws_iam_role.app"), res("aws_kinesis_stream.clicks"), res("aws_db_instance.lookup", {}, "data"),
      ],
      child_modules: [{ address: "module.web", resources: [
        res("module.web.aws_lb.this", { name: "public", load_balancer_type: "application" }), res("module.web.aws_lb_listener.https"), res("module.web.aws_lb_target_group.app"),
        res("module.web.aws_ecs_service.app", { name: "shop", desired_count: 4 }), res("module.web.aws_ecs_task_definition.app", { cpu: "2048", memory: "4096" }),
      ] }],
    } },
    configuration: { root_module: {
      resources: [
        { address: "aws_db_instance.main", expressions: { vpc_security_group_ids: ref("aws_security_group.all.id", "aws_security_group.all") } },
        { address: "aws_elasticache_replication_group.cache", expressions: { security_group_ids: ref("aws_security_group.all.id", "aws_security_group.all") } },
        { address: "aws_lambda_function.mailer", expressions: { role: ref("aws_iam_role.app.arn", "aws_iam_role.app") } },
        { address: "aws_lambda_event_source_mapping.jobs", expressions: { event_source_arn: ref("aws_sqs_queue.jobs.arn", "aws_sqs_queue.jobs"), function_name: ref("aws_lambda_function.mailer.arn", "aws_lambda_function.mailer") } },
      ],
      module_calls: { web: {
        expressions: { env: ref("aws_db_instance.main.address", "aws_db_instance.main", "aws_elasticache_replication_group.cache", "aws_sqs_queue.jobs.url", "aws_sqs_queue.jobs"), sg: ref("aws_security_group.all") },
        module: { resources: [
          { address: "aws_lb.this", expressions: { security_groups: ref("var.sg") } },
          { address: "aws_lb_listener.https", expressions: { load_balancer_arn: ref("aws_lb.this.arn", "aws_lb.this"), default_action: [{ target_group_arn: ref("aws_lb_target_group.app.arn", "aws_lb_target_group.app") }] } },
          { address: "aws_ecs_task_definition.app", expressions: { container_definitions: ref("var.env") } },
          { address: "aws_ecs_service.app", expressions: { task_definition: ref("aws_ecs_task_definition.app.arn", "aws_ecs_task_definition.app"), load_balancer: [{ target_group_arn: ref("aws_lb_target_group.app.arn", "aws_lb_target_group.app") }], network_configuration: [{ security_groups: ref("var.sg") }] } },
        ] },
      } },
    } },
  };
};

describe("Terraform", () => {
  it("draws the parts and only the connections the plan shows", () => {
    const r = importTerraform(JSON.stringify(plan()));
    expect(links(r)).toEqual([
      "aws_elasticache_replication_group.cache > aws_db_instance.main read", // misses
      "aws_sqs_queue.jobs > aws_lambda_function.mailer write async",
      "module.web.aws_ecs_service.app > aws_db_instance.main write",
      "module.web.aws_ecs_service.app > aws_elasticache_replication_group.cache read",
      "module.web.aws_ecs_service.app > aws_sqs_queue.jobs write",
      "module.web.aws_lb.this > module.web.aws_ecs_service.app both",
    ]);
    expect(part(r, "module.web.aws_ecs_service.app")).toMatchObject({ type: "compute", label: "shop", tier: { instanceSize: "compute.medium", replicas: 4 } });
    expect(part(r, "aws_db_instance.main")).toMatchObject({ tier: { instanceSize: "sql.medium", replicas: 1 }, config: { storageGb: 200, multiAZ: true } });
    expect(part(r, "aws_elasticache_replication_group.cache")).toMatchObject({ tier: { instanceSize: "cache.small" }, config: { multiAZ: true, cacheHitRatio: 0.8 } });
    expect(r.architecture.nodes).toHaveLength(9); // two buckets, no replica, no dead-letter queue, no data source
    const said = r.notes.map((n) => `${n.level} ${n.text}`).join("\n");
    for (const s of ["ignored orders-ro is a read replica", "ignored jobs-dlq", "clicks scales its shards on demand", "Not connected to anything in the file", "Traffic: "]) expect(said).toContain(s);
    expect(said).not.toContain("security_group");
    expect(runEngine(r.architecture).verdict).not.toBe("INVALID");
  });
  it("reads a state, instances and their sizes", () => {
    const r = importTerraform({ values: { root_module: { resources: [0, 1, 2].map((i) => ({ address: `aws_instance.web[${i}]`, mode: "managed", type: "aws_instance", name: "web", values: { instance_type: "m7g.xlarge" }, depends_on: ["aws_db_instance.db"] })).concat([{ address: "aws_db_instance.db", mode: "managed", type: "aws_db_instance", name: "db", values: { instance_class: "db.r7g.4xlarge" }, depends_on: [] } as never]) } } });
    expect(part(r, "aws_instance.web")).toMatchObject({ type: "virtual_machine", tier: { instanceSize: "vm.m7g.xlarge", replicas: 3 }, config: { capacityRpsPerReplica: 1000 } });
    expect(links(r)).toEqual(["aws_instance.web > aws_db_instance.db both"]);
    expect(r.notes.map((n) => n.text).join()).toContain("db is db.r7g.4xlarge, priced and sized here as db.m7g.xlarge, the largest: its real cost and capacity are higher");
  });
  it("draws the newer services, leaves out what only alarms people, and says when a plan hides connections", () => {
    const res = (address: string, values = {}) => { const [type, name] = address.split("."); return { address, mode: "managed", type, name, values }; };
    const file = {
      planned_values: { root_module: { resources: [
        res("aws_ecs_service.api", { name: "api", desired_count: 2 }), res("aws_ecs_task_definition.api", { cpu: "1024" }),
        res("aws_kinesis_stream.clicks", { name: "clicks", shard_count: 4 }), res("aws_docdb_cluster.docs", { cluster_identifier: "docs" }), res("aws_docdb_cluster_instance.docs", { instance_class: "db.r6g.large" }),
        res("aws_sfn_state_machine.orders", { name: "orders" }), res("aws_cloudwatch_event_bus.events", { name: "events" }), res("aws_efs_file_system.files"), res("aws_cognito_user_pool.people", { name: "people" }),
        res("aws_wafv2_web_acl.edge", { name: "edge", rule: [{}, {}, {}] }), res("aws_opensearchserverless_collection.search", { name: "vectors" }), res("aws_redshiftserverless_workgroup.reports", { workgroup_name: "reports" }),
        res("aws_sns_topic.alerts", { name: "alerts" }), res("aws_cloudwatch_metric_alarm.cpu"), res("aws_sns_topic_subscription.mail", { protocol: "email" }), res("aws_sns_topic.orders", { name: "order-events" }), res("aws_budgets_budget.month"),
      ] } },
      configuration: { root_module: { resources: [
        { address: "aws_ecs_service.api", expressions: { task_definition: ref("aws_ecs_task_definition.api") } }, { address: "aws_ecs_task_definition.api", expressions: { container_definitions: ref("local.settings") } },
        { address: "aws_docdb_cluster_instance.docs", expressions: { cluster_identifier: ref("aws_docdb_cluster.docs.id", "aws_docdb_cluster.docs") } },
        { address: "aws_cloudwatch_metric_alarm.cpu", expressions: { alarm_actions: ref("aws_sns_topic.alerts.arn", "aws_sns_topic.alerts") } }, { address: "aws_sns_topic_subscription.mail", expressions: { topic_arn: ref("aws_sns_topic.alerts.arn", "aws_sns_topic.alerts") } },
      ] } },
    };
    const r = importTerraform(file), said = r.notes.map((n) => `${n.level} ${n.text}`).join("\n");
    expect(Object.fromEntries(Object.entries(r.sources).map(([k, v]) => [k, r.architecture.nodes.find((n) => n.id === v)!.type]))).toEqual({
      "aws_ecs_service.api": "compute", "aws_kinesis_stream.clicks": "data_stream", "aws_docdb_cluster.docs": "document_db", "aws_sfn_state_machine.orders": "workflow", "aws_cloudwatch_event_bus.events": "event_bus",
      "aws_efs_file_system.files": "file_storage", "aws_cognito_user_pool.people": "auth", "aws_wafv2_web_acl.edge": "firewall", "aws_opensearchserverless_collection.search": "vector_store", "aws_redshiftserverless_workgroup.reports": "warehouse",
      "aws_sns_topic.orders": "pubsub",
    });
    expect(part(r, "aws_kinesis_stream.clicks").tier.replicas).toBe(4); expect(part(r, "aws_docdb_cluster.docs").tier.instanceSize).toBe("docdb.large"); expect(part(r, "aws_wafv2_web_acl.edge").config.units).toEqual({ rules: 3 });
    expect(said).toContain("ignored alerts carries alarms to people"); expect(said).toContain("assumed api: settings come from Terraform locals"); expect(said).not.toContain("budget");
  });
  const state = (...rs: [string, object?][]) => importTerraform({ values: { root_module: { resources: rs.map(([address, values = {}]) => ({ address, mode: "managed", type: address.split(".")[0], name: address.split(".")[1], values, depends_on: [] })) } } });
  const gaps = (r: ImportResult) => runEngine(r.architecture).issues.filter((i) => i.code === "COST_INCOMPLETE").map((i) => i.message);
  it("says when it draws fewer copies than there are, and the total says so too", () => {
    const r = state(["aws_autoscaling_group.web", { desired_capacity: 300 }]);
    expect(r.architecture.nodes[0].tier.replicas).toBe(100);
    expect(r.notes.map((n) => n.text).join()).toContain("web runs 300 replicas");
    expect(gaps(r)).toEqual([expect.stringContaining("runs 300 replicas, of which only 100 are counted")]);
  });
  it("marks a size without a price as missing from the total", () => {
    const r = state(["aws_db_instance.db", { instance_class: "db.r7g.16xlarge" }], ["aws_elasticache_replication_group.c", { node_type: "cache.r7g.4xlarge" }], ["aws_instance.gpu", { instance_type: "g5.xlarge" }], ["aws_instance.big", { instance_type: "m5.24xlarge" }], ["aws_instance.old", { instance_type: "m5.large" }]);
    const said = gaps(r).join();
    for (const s of ["db.r7g.16xlarge", "cache.r7g.4xlarge", "g5.xlarge", "96 vCPU"]) expect(said).toContain(s);
    expect(gaps(r)).toHaveLength(4);
  });
  it("prices NAT gateways and other fixed fees, and names each billed thing it leaves out", () => {
    const r = state(["aws_ecs_service.app", { desired_count: 2 }], ["aws_nat_gateway.a"], ["aws_nat_gateway.b"], ["aws_route53_zone.main"], ["aws_secretsmanager_secret.db"], ["aws_eks_cluster.k"], ["aws_kms_key.main"], ["aws_eip.nat"],
      ["aws_vpc_endpoint.s3", { vpc_endpoint_type: "Gateway" }], ["aws_vpc_endpoint.ecr", { vpc_endpoint_type: "Interface" }], ["aws_appsync_graphql_api.api"], ["aws_iam_role.app"]);
    expect(r.architecture.lineItems).toEqual([{ priceId: "nat.base", quantity: 2 }, { priceId: "k8s.cluster", quantity: 1 }, { priceId: "dns.zone", quantity: 1 }, { priceId: "secrets", quantity: 1 }]);
    expect(runEngine(r.architecture).verdict).not.toBe("INVALID");
    const left = r.notes.filter((n) => n.level === "ignored").map((n) => n.text).join("\n");
    for (const s of ["aws_kms_key.main", "aws_eip.nat", "aws_vpc_endpoint.ecr", "aws_appsync_graphql_api.api"]) expect(left).toContain(s);
    expect(left).not.toMatch(/aws_vpc_endpoint\.s3|aws_iam_role/);
    expect(r.notes.map((n) => n.text).join()).toContain("What passes through the NAT gateways is not in the file");
  });
  it("explains what is wrong with other files", () => {
    expect(() => importTerraform("resource x")).toThrow("terraform show -json");
    expect(() => importTerraform("{}")).toThrow("not from Terraform");
    expect(() => importTerraform({ values: { root_module: { resources: [] } } })).toThrow("No components");
  });
});

describe("Compose", () => {
  const file = `
services:
  proxy: { image: "nginx:1.27", depends_on: [api] }
  api:
    build: .
    deploy: { replicas: 3, resources: { limits: { cpus: "2" } } }
    environment: { DATABASE_URL: "postgres://u:p@db:5432/shop", CACHE: "redis:6379", MQ: "amqp://mq", MODE: "apiary-db-less" }
  worker:
    build: ./worker
    environment: ["MQ=amqp://mq:5672", "DB=db"]
  db: { image: "postgres:16" }
  redis: { image: "redis:7-alpine" }
  mq: { image: "rabbitmq:3-management" }
  grafana: { image: "grafana/grafana", depends_on: [db] }
`;
  it("reads images, sizes and connections", () => {
    const r = importCompose(file);
    expect(links(r)).toEqual(["api > db write", "api > mq write", "api > redis read", "mq > worker write async", "proxy > api both", "redis > db read", "worker > db both"]);
    expect(part(r, "api")).toMatchObject({ type: "compute", tier: { instanceSize: "compute.medium", replicas: 3 } });
    expect(r.notes).toContainEqual({ level: "ignored", text: "grafana (grafana/grafana) is not on the path of a request." });
    expect(runEngine(r.architecture).verdict).not.toBe("INVALID");
  });
  it("knows the images of the newer parts", () => {
    const r = importCompose("services: { docs: { image: 'mongo:7' }, wide: { image: 'cassandra:5' }, reports: { image: 'clickhouse/clickhouse-server' }, vectors: { image: 'qdrant/qdrant' }, login: { image: 'quay.io/keycloak/keycloak' } }");
    expect(["docs", "wide", "reports", "vectors", "login"].map((s) => part(r, s).type)).toEqual(["document_db", "nosql_db", "warehouse", "vector_store", "auth"]);
    expect(runEngine(r.architecture).verdict).not.toBe("INVALID");
  });
  it("breaks loops instead of failing, and refuses other files", () => {
    const r = importCompose("services: { a: { build: ., environment: { X: 'http://b' } }, b: { build: ., environment: { X: 'http://a' } } }");
    expect(r.architecture.edges).toHaveLength(1);
    expect(r.notes.some((n) => n.text.includes("loop"))).toBe(true);
    expect(() => importCompose("a: [")).toThrow("not valid YAML");
    expect(() => importCompose("name: x")).toThrow("no services");
  });
});

/** Two weeks of a system whose API really serves 400 req/s a copy with 5% CPU used at rest, and whose latency is as the
 *  engine says until 60% CPU and then rises steeply. */
function measured(points = 1000) {
  const rows = ["time,node,metric,value"];
  for (let i = 0; i < points; i++) {
    const t = 1_700_000_000 + i * 60, wave = 0.5 + 0.5 * Math.sin(i / 40), rps = 200 + 1300 * wave, noise = Math.sin(i * 7.3) * 1.5;
    const cpu = 5 + (rps / (5 * 400)) * 95 + noise;
    rows.push(`${t},lb1,rps,${rps}`, `${t},api1,rpm,${rps * 60}`, `${t},api1,cpu_ratio,${cpu / 100}`, `${t},api1,latency_s,${(cpu < 60 ? 0.02 : 0.02 + (cpu - 60) * 0.004)}`, `${t},db1,cpu,${10 + noise}`, `${t},db1,rps,${rps * 0.4}`);
  }
  return rows.join("\n");
}

describe("calibration", () => {
  it("recovers a known capacity and knee, and keeps the chart's where the data cannot tell", () => {
    const c = calibrate(sampleW1(), parseMetrics(measured()));
    const api = c.parts.find((p) => p.node === "api1")!, db = c.parts.find((p) => p.node === "db1")!;
    expect(api.capacityRps).toBeGreaterThan(392); expect(api.capacityRps).toBeLessThan(408);
    expect(api.kneePct).toBe(65); // the first 5-point band whose median is past double: 20 ms at 62.5% is 30, at 67.5% is 50
    expect(c.architecture.nodes[1].config.measured).toEqual({ rps: api.capacityRps, tier: "compute.small" });
    expect(db).toMatchObject({ capacityRps: null, note: expect.stringContaining("under 30%") });
    expect(c.architecture.nodes[3].config.measured).toBeUndefined();
    const cpuError = (x: typeof c.before) => Math.abs(x.find((e) => e.node === "api1" && e.metric === "cpu")!.errorPct);
    expect(cpuError(c.before)).toBeGreaterThan(30);
    expect(cpuError(c.after)).toBeLessThan(5);
  });
  it("refuses to fit a line through noise, or too few points", () => {
    const noise = ["time,node,metric,value", ...Array.from({ length: 200 }, (_, i) => [`${i * 60},api1,rps,${100 + ((i * 37) % 100)}`, `${i * 60},api1,cpu,${20 + ((i * 53) % 60)}`]).flat()].join("\n");
    expect(calibrate(sampleW1(), parseMetrics(noise)).parts[0]).toMatchObject({ capacityRps: null, note: expect.stringContaining("something else") });
    expect(calibrate(sampleW1(), parseMetrics(measured(20))).parts.every((p) => p.capacityRps === null)).toBe(true);
    expect(() => calibrate(sampleW1(), parseMetrics("time,node,metric,value\n60,other,rps,1"))).toThrow("Not in the design: other");
  });
  it("reads CloudWatch and Prometheus output", () => {
    const cw = parseMetrics(JSON.stringify({ MetricDataResults: [{ Id: "m1", Label: "api1.rpm", Timestamps: ["2026-12-01T00:00:00Z"], Values: [600] }] }));
    expect([...cw.get("api1")!.get("rps")!.values()]).toEqual([10]);
    const pr = parseMetrics(JSON.stringify({ status: "success", data: { resultType: "matrix", result: [{ metric: { node: "db1", metric: "latency_s" }, values: [[1_700_000_000, "0.25"], [1_700_000_060, "NaN"]] }] } }));
    expect([...pr.get("db1")!.get("latency")!.values()]).toEqual([250]);
    expect(() => parseMetrics("time,node,metric,value\n1,a,speed,3")).toThrow('Unknown metric "speed"');
    expect(() => parseMetrics("a,b\n1,2")).toThrow("time,node,metric,value");
  });
  it("compares only what was measured", () => {
    expect(compareWithMetrics(sampleW1(), parseMetrics("time,node,metric,value\n60,db1,cpu,50"))).toEqual([]);
  });
});

describe("bills", () => {
  it("compares by service, scaled to a month", () => {
    const g = (k: string, v: string) => ({ Keys: [k], Metrics: { UnblendedCost: { Amount: v } } });
    const b = compareBill(sampleW1(), JSON.stringify({ ResultsByTime: [{ TimePeriod: { Start: "2026-11-01", End: "2026-12-01" }, Groups: [g("Amazon Elastic Container Service", "200"), g("Amazon ElastiCache", "30"), g("AWS Key Management Service", "3")] }] }));
    // W1: containers $180.20, cache $37.96; 30 days × (730 ÷ 24 ÷ 30) = 1.01389 of a month
    const line = (s: string) => b.lines.find((l) => l.service.includes(s))!;
    expect(line("Container").actual).toBeCloseTo(202.78, 2); expect(line("Container").errorPct).toBeCloseTo(-11.13, 1);
    expect(b.total).toMatchObject({ predicted: 218.16 }); expect(b.total.actual).toBeCloseTo(233.19, 2);
    expect(b.notInDesign.map((x) => x.service)).toEqual(["AWS Key Management Service"]);
    expect(() => compareBill(sampleW1(), "{}")).toThrow("get-cost-and-usage");
  });
});

describe("the check and the command line", () => {
  const dir = mkdtempSync(join(tmpdir(), "sc-cli-")), file = (name: string, x: unknown) => { const f = join(dir, name); writeFileSync(f, typeof x === "string" ? x : JSON.stringify(x)); return f; };
  const run = (...argv: string[]) => {
    const said = { out: "", err: "" }, o = process.stdout.write, e = process.stderr.write;
    process.stdout.write = ((s: string) => { said.out += s; return true; }) as never; process.stderr.write = ((s: string) => { said.err += s; return true; }) as never;
    try { return { code: main(argv), ...said }; } finally { process.stdout.write = o; process.stderr.write = e; }
  };
  const bigger = () => { const a = sampleW1(); a.nodes[1].tier.replicas = 10; return a; };
  it("passes, fails on a limit and compares with the design before", () => {
    expect(checkDesign(sampleW1()).ok).toBe(true);
    expect(checkDesign(sampleW1(), { budget: 300 })).toMatchObject({ ok: false, failures: [expect.stringMatching(/budget/i)] });
    const r = checkDesign(bigger(), { baseline: sampleW1(), maxCostIncreasePct: 50 });
    expect(r.failures).toEqual(["The cost rises by 55.9%, more than the 50% allowed."]); // $180.20 ÷ $322.15
    expect(r.markdown).toContain("| Monthly cost | $322.15 | $502.35 | +$180.20 | $1,500.00 |");
    expect(checkDesign({ ...sampleW1(), name: "a | b\n<img>" }).markdown).not.toMatch(/<img|a \| b/);
  });
  it("uses its exit code: 0 passes, 1 fails, 2 is misused", () => {
    const f = file("w1.json", sampleW1());
    expect(run("check", f).code).toBe(0);
    expect(run("check", f, "--budget", "100").code).toBe(1);
    expect(JSON.parse(run("check", f, "--max-latency", "50", "--format", "json").out)).toMatchObject({ ok: false, monthlyCost: 322.15, latencyMs: 127.09 });
    for (const bad of [[], ["check"], ["check", "nofile"], ["check", f, "--budget", "lots"], ["check", f, "--nope"], ["dance"], ["check", file("x.json", "{}")], ["check", f, "--max-cost-increase", "5"]]) expect([bad, run(...bad).code]).toEqual([bad, 2]);
  });
  it("says what is wrong, and how the command is used", () => {
    const f = file("w1.json", sampleW1()), said = (...argv: string[]) => { const r = run(...argv); expect([argv, r.code]).toEqual([argv, 2]); return r.err; };
    expect(said("chek", f)).toBe('systemcraft: Unknown command "chek"\nSee: systemcraft --help\n');
    expect(said("check", f, "--budgt", "4")).toBe("systemcraft: Unknown option '--budgt'\nSee: systemcraft --help\n");
    expect(said("review", f, "--budget", "4")).toContain("review has no option --budget");
    expect(said("check", f, "more.json")).toContain('does not know what to do with "more.json"');
    expect(said("check", f, "--format", "yaml")).toContain("--format must be");
    expect(said("check", dir)).toContain("it is a folder");
    expect(said("check", file("empty.json", ""))).toContain("empty.json is empty");
    expect(said("review", f, "-o", join(dir, "no", "x.json"))).toContain("Cannot write");
    expect(said("toString")).toContain("Unknown command");
    for (const cmd of ["check", "import", "review", "export-aws", "plan-budget", "calibrate", "compare-metrics", "compare-bill", "compare-cloud", "compare-regions"]) {
      expect(run("--help").out).toContain(`  ${cmd} `);
      for (const r of [run(cmd, "--help"), run("help", cmd)]) { expect(r.code).toBe(0); expect(r.out).toContain(`  systemcraft ${cmd} `); }
    }
    expect(run("--version").out).toMatch(/^systemcraft \d+\.\d+\.\d+/);
  });
  it("reads files as Windows writes them", () => {
    const text = JSON.stringify(sampleW1()), as = (name: string, b: Buffer) => { const f = join(dir, name); writeFileSync(f, b); return run("check", f).code; };
    expect(as("utf8.json", Buffer.from(`\ufeff${text}`))).toBe(0);
    expect(as("utf16.json", Buffer.from(`\ufeff${text}`, "utf16le"))).toBe(0);
    expect(as("utf16be.json", Buffer.from(`\ufeff${text}`, "utf16le").swap16())).toBe(0);
    expect(run("import", "compose", file("crlf.yml", "services:\r\n  db:\r\n    image: postgres\r\n")).code).toBe(0);
  });
  it("checks a new design, which has nothing to compare with, and fails an empty one", () => {
    const r = run("check", file("w1.json", sampleW1()), "--baseline", "", "--max-cost-increase", "20");
    expect(r.code).toBe(0); expect(r.out).toContain("| | Now | Limit |");
    const none = run("check", file("none.json", { ...sampleW1(), nodes: [], edges: [] }));
    expect(none.code).toBe(1); expect(none.out).toContain("The design has no components.");
  });
  it("reviews a design with its metrics, and fails a build at the level asked for", () => {
    const f = file("w1.json", sampleW1()), m = file("seen.csv", "time,node,metric,value\n0,api1,cpu,97\n60,api1,cpu,96");
    const r = run("review", f, "--metrics", m, "--fail-on", "high");
    expect(r).toMatchObject({ code: 1, err: "" }); expect(r.out).toContain("| high | Booking API is close to its limit at peak | Its CPU reaches 97%");
    expect(run("review", f, "--format", "json").code).toBe(0); expect(JSON.parse(run("review", f, "--format", "json").out).findings.length).toBeGreaterThan(2);
    const fixed = join(dir, "fixed.json"); run("review", f, "--metrics", m, "-o", fixed);
    expect(JSON.parse(readFileSync(fixed, "utf8")).nodes.find((n: { id: string }) => n.id === "api1").tier.replicas).toBeGreaterThan(5);
    for (const bad of [["review"], ["review", f, "--fail-on", "awful"], ["export-aws"], ["export-aws", "-o", "x.json", "--days", "90"], ["plan-budget", f]]) expect([bad, run(...bad).code]).toEqual([bad, 2]);
  });
  it("plans to a budget, and exits 1 when nothing fits it", async () => {
    const f = file("w1.json", sampleW1()), plan = async (usd: string) => { const seen: string[] = [], o = process.stdout.write; process.stdout.write = ((s: string) => { seen.push(s); return true; }) as never; try { return { code: await main(["plan-budget", f, "--budget", usd]), out: seen.join("") }; } finally { process.stdout.write = o; } };
    const rich = await plan("5000"), poor = await plan("300");
    expect(rich.code).toBe(0); expect(rich.out).toContain("**Room to grow**");
    expect(poor.code).toBe(1); expect(poor.out).toContain("No design that carries this load fits the budget.");
  });
  it("compares regions", () => { const r = run("compare-regions", file("w1.json", sampleW1())); expect(r.code).toBe(0); expect(r.out).toContain("| Mumbai (ap-south-1) |"); });
  it("prices the design on Azure", () => {
    const r = run("compare-cloud", file("w1.json", sampleW1()));
    expect(r.code).toBe(0);
    expect(r.out).toContain("| **Total of what both price** | **$1581.59** |");
  });
  it("imports, calibrates and compares through files", () => {
    const out = join(dir, "out.json");
    const i = run("import", "terraform", file("plan.json", plan()), "-o", out);
    expect(i).toMatchObject({ code: 0, err: expect.stringContaining("ignored: orders-ro") });
    expect(run("check", out).code).toBeLessThan(2);
    const m = file("m.csv", measured()), c = run("calibrate", file("w1.json", sampleW1()), m, "-o", out);
    expect(c.err).toMatch(/typical error went from [\d.]+% to [\d.]+%/);
    expect(JSON.parse(readFileSync(out, "utf8")).nodes[1].config.measured.tier).toBe("compute.small");
    expect(run("compare-metrics", file("w1.json", sampleW1()), m, "--max-error", "1").code).toBe(1);
  });
});

describe("percentiles from metrics", () => {
  it("become multiples of the mean, and the design's p99 follows them", () => {
    const rows = ["time,node,metric,value"];
    for (let i = 0; i < 200; i++) { const r = 500 + 400 * Math.sin(i / 9); for (const [m, v] of [["rps", r], ["cpu", r / 20], ["latency", 20], ["p95", 60], ["p99", 200]]) rows.push(`${1.7e9 + i * 60},api1,${m},${v}`); }
    const c = calibrate(sampleW1(), parseMetrics(rows.join("\n"))), api = c.architecture.nodes.find((n) => n.id === "api1")!;
    expect(c.parts[0]).toMatchObject({ p95: 3, p99: 10 }); expect(api.config.observedLatency).toMatchObject({ p95: 3, p99: 10 });
    const plain = structuredClone(c.architecture); delete plain.nodes.find((n) => n.id === "api1")!.config.observedLatency;
    expect(runEngine(c.architecture).latency.p99.value!).toBeGreaterThan(runEngine(plain).latency.p99.value!); // 10 times the mean, not the usual 4.6
    expect(runEngine(c.architecture).latency.mean.value).toBe(runEngine(plain).latency.mean.value);
  });
});
