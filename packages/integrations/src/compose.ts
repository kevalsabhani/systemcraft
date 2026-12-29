// docker-compose.yml to a design. A service becomes a part by its image; a connection comes from an environment value,
// a command or a link that names another service, or from depends_on.
import { parse } from "yaml";
import { Draft, ImportError, type ImportResult } from "./draft";

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : {});
const names = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : Object.keys(obj(x)));

const IMAGES: [RegExp, string][] = [
  [/(^|\/)(postgres|postgis|timescaledb|pgvector|mysql|mariadb|percona|mssql|oracle|cockroach)/, "relational_db"],
  [/(^|\/)(redis|valkey|memcached|keydb|dragonfly)/, "memory_cache"],
  [/(^|\/)(mongo|ferretdb)/, "document_db"],
  [/(^|\/)(cassandra|scylla|couchdb|dynamodb-local)/, "nosql_db"],
  [/(^|\/)(clickhouse)/, "warehouse"],
  [/(^|\/)(rabbitmq|activemq|elasticmq|nats)/, "message_queue"],
  [/(^|\/)(cp-kafka|kafka|redpanda|pulsar)/, "message_broker"],
  [/(^|\/)(minio)/, "object_storage"],
  [/(^|\/)(qdrant|weaviate|milvus|chroma)/, "vector_store"],
  [/(^|\/)(keycloak|authentik|zitadel)/, "auth"],
  [/(^|\/)(elasticsearch|opensearch|meilisearch|typesense|solr)/, "search"],
  [/(^|\/)(nginx|traefik|haproxy|caddy|envoy)/, "load_balancer"],
  [/(^|\/)(kong|krakend|tyk)/, "api_gateway"],
];
/** Tools that sit beside a system rather than serve its requests. */
const SIDE = /(^|\/)(prometheus|grafana|jaeger|zipkin|loki|promtail|otel|opentelemetry|cadvisor|node-exporter|adminer|pgadmin|phpmyadmin|mailhog|mailpit|cp-zookeeper|zookeeper|watchtower|portainer|redis-commander|kafka-ui|certbot)/;

export function importCompose(input: string): ImportResult {
  let doc: Obj;
  try { doc = obj(parse(input, { maxAliasCount: 50 })); } catch (e) { throw new ImportError(`This is not valid YAML: ${(e as Error).message.split("\n")[0]}`); }
  const services = Object.entries(obj(doc.services)).map(([name, s]) => ({ name, s: obj(s) }));
  if (!services.length) throw new ImportError("This file has no services, so it is not a Compose file.");
  const d = new Draft();
  for (const { name, s } of services) {
    const image = String(s.image ?? "").toLowerCase().split("@")[0];
    if (SIDE.test(image)) { d.note("ignored", `${name} (${image}) is not on the path of a request.`); continue; }
    const type = IMAGES.find(([re]) => re.test(image))?.[1] ?? "compute";
    const deploy = obj(s.deploy), limits = obj(obj(deploy.resources).limits);
    const replicas = Number(deploy.replicas ?? s.scale ?? 1), cpus = Number(limits.cpus ?? s.cpus ?? NaN);
    if (type !== "compute") { d.add(name, type, name, undefined, type === "message_broker" ? 3 : 1, /_db$|storage$/.test(type) ? { storageGb: 100 } : {}); d.note("assumed", `${name} (${image}) is drawn as the managed AWS service that does the same job, at its smallest size.`); continue; }
    if (!Number.isFinite(cpus)) d.note("assumed", `${name} has no CPU limit in the file, so it is drawn with 1 vCPU.`);
    d.add(name, type, name, d.computeSize(Number.isFinite(cpus) ? cpus : 1, name), replicas);
  }
  const link = (from: string, to: string) => {
    const entry = (t?: string) => t === "load_balancer" || t === "api_gateway";
    if (entry(d.typeOf(to)) && !entry(d.typeOf(from))) return; // "waits for the proxy" is not a call to it
    if (d.typeOf(from) !== "compute" && !entry(d.typeOf(from))) return; // a database does not call anyone
    d.link(from, to);
  };
  for (const { name, s } of services) {
    const env = Array.isArray(s.environment) ? s.environment.map(String).map((x) => x.slice(x.indexOf("=") + 1)) : Object.values(obj(s.environment)).map(String);
    const said = [...env, ...(Array.isArray(s.command) ? s.command.map(String) : [String(s.command ?? "")])];
    // the name as a host: redis, redis:6379, http://api/, user:pass@db:5432
    for (const o of services) if (o.name !== name) {
      const host = new RegExp(`(^|[/@,;=\\s])${o.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[:/,;\\s])`);
      if (said.some((v) => host.test(v))) link(name, o.name);
    }
    for (const o of [...names(s.depends_on), ...names(s.links).map((l) => l.split(":")[0])]) link(name, o);
  }
  for (const { name } of services) if (/worker|consumer|processor/i.test(name)) for (const { name: q } of services) if (/queue|broker/.test(d.typeOf(q) ?? "")) d.turn(name, q);
  return d.finish("Imported from Compose", "Compose file");
}
