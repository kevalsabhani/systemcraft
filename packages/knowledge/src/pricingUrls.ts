// The official AWS pricing page behind every row of the base price chart. Kept apart from the generated price book, which must stay identical to its CSV.
// Matched by row id, then by the prefix before the first dot.

const BY_ID: Record<string, string> = {
  function: "https://aws.amazon.com/lambda/pricing/",
  "function.gb_second": "https://aws.amazon.com/lambda/pricing/",
  worker: "https://aws.amazon.com/fargate/pricing/",
  batch: "https://aws.amazon.com/fargate/pricing/",
  scheduler: "https://aws.amazon.com/eventbridge/pricing/",
  workflow: "https://aws.amazon.com/step-functions/pricing/",
  websocket: "https://aws.amazon.com/api-gateway/pricing/",
  pooler: "https://aws.amazon.com/rds/proxy/pricing/",
  queue: "https://aws.amazon.com/sqs/pricing/",
  dlq: "https://aws.amazon.com/sqs/pricing/",
  pubsub: "https://aws.amazon.com/sns/pricing/",
  stream: "https://aws.amazon.com/kinesis/data-streams/pricing/",
  etl: "https://aws.amazon.com/glue/pricing/",
  warehouse: "https://aws.amazon.com/redshift/pricing/",
  objectstore: "https://aws.amazon.com/s3/pricing/",
  search: "https://aws.amazon.com/opensearch-service/pricing/",
  cdn: "https://aws.amazon.com/cloudfront/pricing/",
  auth: "https://aws.amazon.com/cognito/pricing/",
  email: "https://aws.amazon.com/ses/pricing/",
  "zone.transfer": "https://aws.amazon.com/ec2/pricing/on-demand/",
  secrets: "https://aws.amazon.com/secrets-manager/pricing/",
  logging: "https://aws.amazon.com/cloudwatch/pricing/",
  monitoring: "https://aws.amazon.com/cloudwatch/pricing/",
};

const BY_PREFIX: Record<string, string> = {
  lb: "https://aws.amazon.com/elasticloadbalancing/pricing/",
  alb: "https://aws.amazon.com/elasticloadbalancing/pricing/",
  objectstore: "https://aws.amazon.com/s3/pricing/",
  cdn: "https://aws.amazon.com/cloudfront/pricing/",
  logs: "https://aws.amazon.com/cloudwatch/pricing/",
  egress: "https://aws.amazon.com/ec2/pricing/on-demand/",
  compute: "https://aws.amazon.com/fargate/pricing/",
  apigw: "https://aws.amazon.com/api-gateway/pricing/",
  sql: "https://aws.amazon.com/rds/postgresql/pricing/",
  nosql: "https://aws.amazon.com/dynamodb/pricing/on-demand/",
  cache: "https://aws.amazon.com/elasticache/pricing/",
  broker: "https://aws.amazon.com/msk/pricing/",
  dns: "https://aws.amazon.com/route53/pricing/",
  waf: "https://aws.amazon.com/waf/pricing/",
  nat: "https://aws.amazon.com/vpc/pricing/",
  vm: "https://aws.amazon.com/ec2/pricing/on-demand/",
  k8s: "https://aws.amazon.com/eks/pricing/",
  stream: "https://aws.amazon.com/kinesis/data-streams/pricing/",
  events: "https://aws.amazon.com/eventbridge/pricing/",
  docdb: "https://aws.amazon.com/documentdb/pricing/",
  files: "https://aws.amazon.com/efs/pricing/",
  vectors: "https://aws.amazon.com/opensearch-service/pricing/",
  warehouse: "https://aws.amazon.com/redshift/pricing/",
  model: "https://aws.amazon.com/bedrock/pricing/",
};

/** The official pricing page for a price-chart row, or undefined for an unknown row. */
export function priceRowUrl(rowId: string): string | undefined {
  return BY_ID[rowId] ?? BY_PREFIX[rowId.split(".")[0]];
}
