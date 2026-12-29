// `terraform show -json` (a saved plan or the state) to a design. Parts come from the resources; connections only from
// what the file shows: references between resources, listeners, integrations, event sources and subscriptions.
import { getType } from "@systemcraft/knowledge";
import { Draft, ImportError, rpsForVcpu, type ImportResult } from "./draft";

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const text = (x: unknown) => (typeof x === "string" ? x : "");
const num = (x: unknown) => { const n = Number(x); return x !== null && x !== "" && Number.isFinite(n) ? n : undefined; };

interface Res { address: string; base: string; type: string; name: string; values: Obj; dependsOn: string[] }

/** Changes how a part is billed or scaled but is not a part, or only wires others together. Not worth a note. */
const QUIET = /^(aws_(budgets|iam|security_group|vpc|subnet|route|internet_gateway|nat_gateway|eip|kms|acm|cloudwatch|ssm|secretsmanager|lb_|alb_|ecs_cluster|ecs_task|ecr|db_subnet|db_parameter|elasticache_(subnet|parameter)|s3_bucket_|lambda_(permission|alias|layer|event_source_mapping)|appautoscaling|autoscaling_(attachment|policy)|launch|apigatewayv2_(stage|route|integration|domain|api_mapping|authorizer|deployment)|api_gateway_(?!rest_api)|sqs_queue_|sns_topic_|default_|network|flow|service_discovery|wafv2|dynamodb_table_item|key_pair|vpc_endpoint)|random_|null_|local_|tls_|time_|archive_|data\.)/;

/** What its owner calls it. */
function nameOf(r: Res): string {
  const v = r.values, keyed = /\["([^"]+)"\]$/.exec(r.address)?.[1];
  return text(v.name) || text(v.identifier) || text(v.function_name) || text(v.bucket) || text(v.replication_group_id) || (keyed ? `${r.name} ${keyed}` : r.name);
}

/** Billed by AWS and not a part. With a price id, its fixed fee is added to the total; without one, the import names it. */
const BILLED: { type: RegExp; one: string; many: string; price?: string; when?: (v: Obj) => boolean }[] = [
  { type: /^aws_nat_gateway$/, one: "NAT gateway", many: "NAT gateways", price: "nat.base" },
  { type: /^aws_eks_cluster$/, one: "Kubernetes control plane", many: "Kubernetes control planes", price: "k8s.cluster" },
  { type: /^aws_route53_zone$/, one: "DNS zone", many: "DNS zones", price: "dns.zone" },
  { type: /^aws_secretsmanager_secret$/, one: "secret", many: "secrets", price: "secrets" },
  { type: /^aws_eip$/, one: "public IP address", many: "public IP addresses" },
  { type: /^aws_kms_key$/, one: "encryption key", many: "encryption keys" },
  { type: /^aws_vpc_endpoint$/, one: "interface endpoint", many: "interface endpoints", when: (v) => /^(interface|gatewayloadbalancer)$/i.test(text(v.vpc_endpoint_type)) },
  { type: /^aws_cloudwatch_(metric_alarm|composite_alarm)$/, one: "alarm", many: "alarms" },
  { type: /^aws_cloudwatch_dashboard$/, one: "dashboard", many: "dashboards" },
  { type: /^aws_cloudwatch_log_group$/, one: "log group (storage only)", many: "log groups (storage only)" },
  { type: /^aws_ecr_repository$/, one: "image repository", many: "image repositories" },
  { type: /^aws_flow_log$/, one: "network flow log", many: "network flow logs" },
  { type: /^aws_networkfirewall_firewall$/, one: "network firewall", many: "network firewalls" },
  { type: /^aws_acmpca_certificate_authority$/, one: "private certificate authority", many: "private certificate authorities" },
  { type: /^aws_ssm_parameter$/, one: "advanced parameter", many: "advanced parameters", when: (v) => text(v.tier) === "Advanced" },
  { type: /^aws_route53_health_check$/, one: "health check", many: "health checks" },
];

/** A reference into these says nothing about who calls whom: half the file shares them. */
const NOT_A_CALL = /^aws_(iam|security_group|vpc|subnet|route|kms|acm|cloudwatch|ecs_cluster|db_subnet|elasticache_subnet|internet|nat|eip|key_pair)/;

export function importTerraform(input: string | unknown): ImportResult {
  let doc: Obj;
  try { doc = obj(typeof input === "string" ? JSON.parse(input) : input); }
  catch { throw new ImportError("This is not JSON. Make the file with: terraform show -json plan.out > plan.json"); }
  const values = obj(doc.planned_values).root_module ? obj(doc.planned_values) : obj(doc.values);
  if (!values.root_module) throw new ImportError("This JSON is not from Terraform. Make the file with: terraform show -json plan.out > plan.json");

  const all: Res[] = [];
  const walk = (m: Obj) => {
    for (const r of list(m.resources).map(obj)) {
      if (r.mode === "data") continue;
      const address = text(r.address);
      // web[0], web[1] are copies of one part; queue["orders"], queue["mail"] are different parts
      all.push({ address, base: address.replace(/\[[^\]]*\]/g, ""), type: text(r.type), name: text(r.name), values: obj(r.values), dependsOn: list(r.depends_on).map(text) });
    }
    list(m.child_modules).forEach((c) => walk(obj(c)));
  };
  walk(obj(values.root_module));
  const refs = references(obj(obj(doc.configuration).root_module), all);

  const d = new Draft();
  const parts = new Map<string, string[]>(); // base address → the parts' names in the draft
  const put = (r: Res, type: string, size: string | undefined, replicas: number, config = {}) => {
    const key = /\["/.test(r.address) ? r.address : r.base;
    if (d.has(key)) return;
    d.add(key, type, nameOf(r), size, replicas, config);
    parts.set(r.base, [...(parts.get(r.base) ?? []), key]);
  };
  const copies = (r: Res) => all.filter((x) => x.base === r.base && !/\["/.test(x.address)).length || 1;
  const byBase = (base: string) => all.find((r) => r.base === base);

  for (const r of all) {
    const v = r.values, label = nameOf(r);
    switch (r.type) {
      case "aws_lb": case "aws_alb":
        if (v.load_balancer_type && v.load_balancer_type !== "application") d.note("assumed", `${label} is a ${text(v.load_balancer_type)} load balancer, drawn and priced as an application one.`);
        put(r, "load_balancer", "lb.small", 1); break;
      case "aws_apigatewayv2_api": case "aws_api_gateway_rest_api":
        if (r.type === "aws_api_gateway_rest_api") d.note("assumed", `${label} is a REST API, priced here as an HTTP API, which costs less.`);
        if (v.protocol_type === "WEBSOCKET") put(r, "websocket", undefined, 1); else put(r, "api_gateway", undefined, 1);
        break;
      case "aws_ecs_service": {
        const taskBase = refs(r.base).find((b) => byBase(b)?.type === "aws_ecs_task_definition");
        const cpu = num(obj(taskBase && byBase(taskBase)?.values).cpu);
        if (cpu === undefined) d.note("assumed", `${label}: the task's CPU is not in the file, so it is drawn with 1 vCPU.`);
        put(r, "compute", d.computeSize((cpu ?? 1024) / 1024, label), num(v.desired_count) ?? 1); break;
      }
      case "aws_instance": put(r, ...machine(d, label, text(v.instance_type)), copies(r), machineConfig(text(v.instance_type))); break;
      case "aws_autoscaling_group": {
        const lt = refs(r.base).map(byBase).find((x) => x?.type.startsWith("aws_launch"));
        const kind = text(lt?.values.instance_type);
        put(r, ...machine(d, label, kind), num(v.desired_capacity) ?? num(v.min_size) ?? 1, machineConfig(kind)); break;
      }
      case "aws_lambda_function": put(r, "serverless", undefined, 1); if (num(v.memory_size) && num(v.memory_size) !== 512) d.note("assumed", `${label} has ${num(v.memory_size)} MB of memory. Functions are priced here at 512 MB and 100 ms.`); break;
      case "aws_db_instance": {
        if (v.replicate_source_db || refs(r.base).some((b) => b !== r.base && byBase(b)?.type === "aws_db_instance")) { d.note("ignored", `${label} is a read replica. Add it to its database as a replica.`); break; }
        put(r, "relational_db", database(d, label, text(v.instance_class)), 1, { storageGb: num(v.allocated_storage) ?? 100, multiAZ: v.multi_az === true }); break;
      }
      case "aws_rds_cluster": {
        const inst = all.filter((x) => x.type === "aws_rds_cluster_instance" && refs(x.base).includes(r.base));
        d.note("assumed", `${label} is an Aurora cluster, priced here as RDS. Aurora's storage and requests are billed differently.`);
        put(r, "relational_db", database(d, label, text(inst[0]?.values.instance_class)), inst.length || 1, { storageGb: 100, multiAZ: false }); break;
      }
      case "aws_rds_cluster_instance": break;
      case "aws_dynamodb_table": if (v.billing_mode === "PROVISIONED") d.note("assumed", `${label} uses provisioned capacity, priced here as on-demand.`); put(r, "nosql_db", undefined, 1, { storageGb: 10 }); d.note("assumed", `${label} holds 10 GB.`); break;
      case "aws_elasticache_cluster": case "aws_elasticache_replication_group":
        put(r, "memory_cache", cache(d, label, text(v.node_type)), num(v.num_node_groups) ?? 1, { multiAZ: (num(v.num_cache_clusters) ?? 1) > 1 || (num(v.replicas_per_node_group) ?? 0) > 0 }); break;
      case "aws_s3_bucket": put(r, "object_storage", undefined, 1, { storageGb: 100 }); d.note("assumed", `${label} holds 100 GB.`); break;
      case "aws_sqs_queue": if (/dlq|dead/i.test(r.base + label)) { d.note("ignored", `${label} looks like a dead-letter queue: it carries failures only.`); break; } put(r, "message_queue", undefined, 1); break;
      case "aws_sns_topic": {
        const users = all.filter((x) => x.base !== r.base && refs(x.base).includes(r.base));
        const alarmsOnly = users.length > 0 && users.every((x) => /^aws_(cloudwatch|budgets)/.test(x.type) || (x.type === "aws_sns_topic_subscription" && /^(email|email-json|sms)$/.test(text(x.values.protocol))));
        if (alarmsOnly) { d.note("ignored", `${label} carries alarms to people, not requests.`); break; }
        put(r, "pubsub", undefined, 1); break;
      }
      case "aws_msk_cluster": put(r, "message_broker", broker(d, label, text(obj(list(v.broker_node_group_info)[0]).instance_type)), num(v.number_of_broker_nodes) ?? 3); break;
      case "aws_kinesis_stream": put(r, "data_stream", undefined, num(v.shard_count) || 1); if (!num(v.shard_count)) d.note("assumed", `${label} scales its shards on demand, priced here as one provisioned shard.`); break;
      case "aws_cloudwatch_event_bus": put(r, "event_bus", undefined, 1); break;
      case "aws_sfn_state_machine": put(r, "workflow", undefined, 1); d.note("assumed", `${label} takes 5 steps a run.`); break;
      case "aws_wafv2_web_acl": case "aws_waf_web_acl": put(r, "firewall", undefined, 1, { units: { rules: list(v.rule).length || 1 } }); break;
      case "aws_cognito_user_pool": put(r, "auth", undefined, 1); d.note("assumed", `${label} has 1,000 active users above the free ones.`); break;
      case "aws_efs_file_system": put(r, "file_storage", undefined, 1, { storageGb: 100 }); d.note("assumed", `${label} holds 100 GB.`); break;
      case "aws_docdb_cluster": {
        const inst = all.filter((x) => x.type === "aws_docdb_cluster_instance" && refs(x.base).includes(r.base));
        const kind = text(inst[0]?.values.instance_class), size = /t4g|t3/.test(kind) || !kind ? "docdb.medium" : /\.large$/.test(kind) ? "docdb.large" : "docdb.xlarge";
        if (/\.\d+xlarge$/.test(kind)) d.tooLarge(label, kind);
        d.note("assumed", `${label} is ${kind || "of unknown size"}, priced here as the nearest of three sizes. Set how many requests a second it serves.`);
        put(r, "document_db", size, inst.length || 1, { storageGb: 100, multiAZ: false }); break;
      }
      case "aws_docdb_cluster_instance": break;
      case "aws_opensearchserverless_collection": put(r, "vector_store", undefined, 1); d.note("assumed", `${label} uses 2 compute units.`); break;
      case "aws_redshiftserverless_workgroup": put(r, "warehouse", undefined, 1); d.note("assumed", `${label} uses 240 RPU-hours a month.`); break;
      case "aws_cloudfront_distribution": put(r, "cdn", undefined, 1); break;
      case "aws_opensearch_domain": case "aws_elasticsearch_domain": put(r, "search", undefined, num(obj(list(v.cluster_config)[0]).instance_count) ?? 1); d.note("assumed", `${label}: search has no price-chart capacity. Set the requests a second one node serves.`); break;
      default: if (!QUIET.test(r.type) && !BILLED.some((b) => b.type.test(r.type))) d.note("ignored", `${r.address}: SystemCraft has no ${r.type}, so any charge for it is not in the total.`);
    }
  }

  for (const b of BILLED) {
    const found = all.filter((r) => b.type.test(r.type) && (!b.when || b.when(r.values)));
    if (!found.length) continue;
    const what = `${found.length} ${found.length === 1 ? b.one : b.many}`;
    if (b.price) { d.extra(b.price, found.length); d.note("found", `${what}, added to the bill as an extra line.`); }
    else d.note("ignored", `${what}, billed by AWS and not in the total: ${found.slice(0, 5).map((r) => r.address).join(", ")}${found.length > 5 ? ` and ${found.length - 5} more` : ""}.`);
    if (b.price === "nat.base") d.note("assumed", "What passes through the NAT gateways is not in the file. Add it under Extra costs: AWS charges for each GB.");
  }

  const link = (from: string[], to: string[]) => { for (const a of from) for (const b of to) for (const x of parts.get(a) ?? []) for (const y of parts.get(b) ?? []) d.link(x, y); };
  const partsIn = (bases: string[]) => bases.filter((b) => parts.has(b));
  const via = (r: Res, key: string) => refs(r.base, key);
  const roleOf = (base: string) => getType(d.typeOf((parts.get(base) ?? [""])[0]) ?? "")?.role;

  // target group → the load balancers whose listeners send to it
  const front = new Map<string, string[]>();
  for (const r of all) if (/^aws_(a?lb)_listener/.test(r.type)) {
    const near = [r.base, ...via(r, "listener_arn")];
    const lbs = near.flatMap((b) => refs(b, "load_balancer_arn")).filter((b) => parts.has(b));
    for (const tg of refs(r.base)) if (/target_group$/.test(byBase(tg)?.type ?? "")) front.set(tg, [...(front.get(tg) ?? []), ...lbs]);
  }
  for (const r of all) {
    if (/target_group_attachment|autoscaling_attachment/.test(r.type)) {
      const lbs = refs(r.base).flatMap((b) => front.get(b) ?? []);
      link(lbs, partsIn(refs(r.base)).filter((b) => roleOf(b) === "compute"));
    } else if (r.type === "aws_lambda_event_source_mapping") link(partsIn(via(r, "event_source_arn")), partsIn(via(r, "function_name")));
    else if (r.type === "aws_sns_topic_subscription") link(partsIn(via(r, "topic_arn")), partsIn(via(r, "endpoint")));
    else if (r.type === "aws_wafv2_web_acl_association") link(partsIn(via(r, "web_acl_arn")), partsIn(via(r, "resource_arn")));
    else if (/integration$/.test(r.type)) link(partsIn([...via(r, "api_id"), ...via(r, "rest_api_id")]), partsIn([...via(r, "integration_uri"), ...via(r, "uri")]));
    if (!parts.has(r.base)) continue;
    const role = roleOf(r.base);
    if (role !== "compute" && r.type !== "aws_cloudfront_distribution") continue;
    // follow references through what is not a part (a task definition, a launch template) to the parts behind it
    const seen = new Set([r.base]), next = [r.base];
    while (next.length) {
      for (const b of refs(next.pop()!)) {
        if (seen.has(b)) continue;
        seen.add(b);
        const type = byBase(b)?.type ?? "";
        if (front.has(b)) { link(front.get(b)!, [r.base]); continue; }
        if (parts.has(b)) { if (r.type === "aws_cloudfront_distribution" || roleOf(b) !== "entry") link([r.base], [b]); continue; }
        if (!NOT_A_CALL.test(type)) next.push(b);
      }
    }
  }
  const hidden = [...parts.keys()].filter((b) => roleOf(b) === "compute" && usesLocals(obj(obj(doc.configuration).root_module), [b, ...refs(b)]));
  if (hidden.length) d.note("assumed", `${hidden.flatMap((b) => parts.get(b)!).map((k) => d.labelOf(k)).join(", ")}: settings come from Terraform locals, whose contents a plan does not show. Check its connections: some may be missing.`);
  if (!doc.configuration) d.note("assumed", "This is a state file, which shows fewer connections than a plan. For more, use: terraform show -json plan.out");
  return d.finish("Imported from Terraform", "Terraform file");
}

/** Does one of these resources take a value from a `local`? */
function usesLocals(root: Obj, bases: string[]): boolean {
  const walk = (m: Obj, path: string): boolean => list(m.resources).map(obj).some((r) => bases.includes(path + text(r.address)) && /"local\./.test(JSON.stringify(r.expressions ?? {})))
    || Object.entries(obj(m.module_calls)).some(([name, c]) => walk(obj(obj(c).module), `${path}module.${name}.`));
  return walk(root, "");
}

// ---------------- sizes ----------------

const VCPU: Record<string, number> = { nano: 2, micro: 2, small: 2, medium: 2, large: 2, xlarge: 4 };
function vcpuOf(kind: string): number { const size = kind.split(".").pop() ?? ""; const m = /^(\d+)xlarge$/.exec(size); return m ? Number(m[1]) * 4 : /^[mcr]\dg?\w*\.medium$/.test(kind.replace(/^(db|cache)\./, "")) ? 1 : VCPU[size] ?? 2; }

export function machine(d: Draft, label: string, kind: string): [string, string] {
  if (getType("virtual_machine")?.tiers.includes(`vm.${kind}`)) { d.note("assumed", `${label}: one ${kind} serves ${rpsForVcpu(vcpuOf(kind))} requests a second, as the price chart assumes for its CPUs. Measure it and set your own.`); return ["virtual_machine", `vm.${kind}`]; }
  if (!kind) d.note("assumed", `${label}: the instance type is not in the file.`);
  else d.note("assumed", `${label}: ${kind} has no price here, so it is drawn as a container with as many CPUs.`);
  const size = d.computeSize(kind ? vcpuOf(kind) : 1, label);
  // a graphics or large-memory machine costs many times what its CPUs would
  if (kind && !/^[mcrta]\d/.test(kind)) d.tooLarge(label, kind);
  return ["compute", size];
}
export const machineConfig = (kind: string) => (getType("virtual_machine")?.tiers.includes(`vm.${kind}`) ? { capacityRpsPerReplica: rpsForVcpu(vcpuOf(kind)) } : {});

/** The three database sizes are db.t4g.medium, db.m7g.large and db.m7g.xlarge. */
export function database(d: Draft, label: string, kind: string): string {
  const [, family = "", size = ""] = kind.split(".");
  const t = /^t/.test(family) || !kind ? (/xlarge/.test(size) ? "sql.large" : size === "large" ? "sql.medium" : "sql.small") : size === "medium" ? "sql.small" : size === "large" ? "sql.medium" : "sql.large";
  const exact: Record<string, string> = { "sql.small": "db.t4g.medium", "sql.medium": "db.m7g.large", "sql.large": "db.m7g.xlarge" };
  if (/^\d+xlarge$/.test(size)) d.tooLarge(label, kind);
  if (kind !== exact[t]) d.note("assumed", kind ? `${label} is ${kind}, priced and sized here as ${exact[t]}${/^\d+xlarge$/.test(size) ? ", the largest: its real cost and capacity are higher" : ""}.` : `${label}: the instance class is not in the file, so it is drawn as ${exact[t]}.`);
  return t;
}
export function cache(d: Draft, label: string, kind: string): string {
  const [, family = "", size = ""] = kind.split(".");
  const t = /^t/.test(family) || !kind ? "cache.small" : size === "large" && !/^r/.test(family) ? "cache.medium" : "cache.large";
  const exact: Record<string, string> = { "cache.small": "cache.t4g.medium", "cache.medium": "cache.m7g.large", "cache.large": "cache.r7g.large" };
  if (/xlarge$/.test(size)) d.tooLarge(label, kind);
  if (kind !== exact[t]) d.note("assumed", `${label} is ${kind || "of unknown size"}, priced and sized here as ${exact[t]}${/xlarge$/.test(size) ? ", the largest: its real cost and capacity are higher" : ""}.`);
  return t;
}
function broker(d: Draft, label: string, kind: string): string {
  const size = kind.split(".").pop() ?? "", t = size === "small" ? "broker.small" : size === "large" ? "broker.medium" : "broker.large";
  if (/^\d+xlarge$/.test(size)) d.tooLarge(label, kind);
  d.note("assumed", `${label} is ${kind || "of unknown size"}, priced and sized here as the ${t.split(".")[1]} broker.`);
  return t;
}

// ---------------- references ----------------

/**
 * Which resources a resource refers to, as base addresses. From the plan's configuration, where a reference can pass
 * through module inputs and outputs, and from `depends_on` in a state.
 */
function references(root: Obj, all: Res[]): (base: string, key?: string) => string[] {
  const modules = new Map<string, { m: Obj; parent: string | null; call: Obj }>();
  const visit = (m: Obj, path: string, parent: string | null, call: Obj) => {
    modules.set(path, { m, parent, call });
    for (const [name, c] of Object.entries(obj(m.module_calls))) visit(obj(obj(c).module), `${path}module.${name}.`, path, obj(obj(c).expressions));
  };
  visit(root, "", null, {});
  const exprs = new Map<string, { path: string; e: Obj }>();
  for (const [path, { m }] of modules) for (const r of list(m.resources).map(obj)) exprs.set(path + text(r.address), { path, e: obj(r.expressions) });
  const known = new Set(all.map((r) => r.base));

  const collect = (x: unknown, out: string[] = []): string[] => {
    if (Array.isArray(x)) x.forEach((y) => collect(y, out));
    else if (x && typeof x === "object") { const o = x as Obj; if (Array.isArray(o.references)) out.push(...o.references.map(text)); else Object.values(o).forEach((y) => collect(y, out)); }
    return out;
  };
  const resolve = (path: string, ref: string, depth = 0): string[] => {
    if (depth > 10) return [];
    const p = ref.replace(/\[[^\]]*\]/g, "").split(".");
    if (p[0] === "var") { const mod = modules.get(path); return mod?.parent === null || !mod ? [] : collect(mod.call[p[1]]).flatMap((r) => resolve(mod.parent!, r, depth + 1)); }
    if (p[0] === "module") { const child = `${path}module.${p[1]}.`; return p[2] ? collect(obj(obj(modules.get(child)?.m.outputs)[p[2]]).expression).flatMap((r) => resolve(child, r, depth + 1)) : []; }
    const base = `${path}${p[0]}.${p[1]}`;
    return known.has(base) ? [base] : [];
  };
  const byKey = new Map<string, string[]>();
  return (base, key) => {
    const k = `${base} ${key ?? ""}`;
    let hit = byKey.get(k);
    if (!hit) {
      const x = exprs.get(base);
      const fromConfig = x ? collect(key ? x.e[key] : x.e).flatMap((r) => resolve(x.path, r)) : [];
      const deps = all.filter((r) => r.base === base).flatMap((r) => r.dependsOn).map((r) => r.replace(/\[[^\]]*\]/g, "")).filter((r) => known.has(r));
      hit = [...new Set(x ? fromConfig : deps)].filter((b) => b !== base);
      byKey.set(k, hit);
    }
    return hit;
  };
}
