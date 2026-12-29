// What a review of a running system looks for, with AWS's published threshold and page for each rule (read 2026-12-23).
// Where AWS publishes no number, the text says so. The engine (review.ts) works out the figures.
const WA = "https://docs.aws.amazon.com/wellarchitected/latest";
const TA = "https://docs.aws.amazon.com/awssupport/latest/user";
const CO = "https://docs.aws.amazon.com/compute-optimizer/latest/ug";
const ALARMS = "https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Best_Practice_Recommended_Alarms_AWS_Services.html";

export interface ReviewRule { source: string; url: string }

export const REVIEW = {
  /** CPU at the 99th percentile. AWS's recommended alarms start at 80%, and databases at 90%. */
  busyCpuPct: 80, criticalCpuPct: 90,
  /** memory: Compute Optimizer's default leaves 20% free */
  busyMemoryPct: 80,
  /** a cache should answer at least this share of reads */
  hitRatePct: 80,
  /** AWS's example of the room to keep under a quota is 15% */
  quotaPct: 85,
  errorsPct: 5,
  freeStoragePct: { high: 10, medium: 20 },
  /** a smaller size is suggested only when it saves this much of the part's cost, and this many dollars a month */
  minSaving: { share: 0.05, usd: 5 },
  /** ingestion price of the cheaper log class against the standard one: $0.25 and $0.50 a GB */
  cheaperLogs: 0.5,
  rules: {
    overloaded: { source: "AWS recommended alarms: CPU at 80%, databases at 90%", url: ALARMS },
    limit: { source: "Well-Architected REL01: keep a buffer under every quota, for example 15%", url: `${WA}/reliability-pillar/rel_manage_service_limits_suff_buffer_limits.html` },
    single: { source: "Well-Architected REL10-BP01, risk: high. Use more than one zone", url: `${WA}/reliability-pillar/rel_fault_isolation_multiaz_region_system.html` },
    survive: { source: "Well-Architected REL11-BP05: have the capacity to lose a zone already running", url: `${WA}/reliability-pillar/rel_withstand_component_failures_static_stability.html` },
    deadLetters: { source: "Well-Architected REL05-BP04: move messages that keep failing out of the queue", url: `${WA}/reliability-pillar/rel_mitigate_interaction_failure_fail_fast.html` },
    oversized: { source: "Compute Optimizer: oversized when a smaller size still leaves 20% of CPU and memory free", url: `${CO}/rightsizing-preferences.html` },
    idle: { source: "Compute Optimizer: a container is idle under 1% CPU, a virtual machine under 5%", url: `${CO}/view-idle-recommendations.html` },
    cache: { source: "Well-Architected PERF03-BP05: cache repeated reads, and aim for 80% hits or more", url: `${WA}/performance-efficiency-pillar/perf_data_access_patterns_caching.html` },
    queue: { source: "Well-Architected REL04-BP02: put a queue between components that need not wait for each other", url: `${WA}/reliability-pillar/rel_prevent_interaction_failure_loosely_coupled_system.html` },
    backups: { source: "Trusted Advisor: red when backups are kept for 0 days", url: `${TA}/fault-tolerance-checks.html` },
    storage: { source: "Trusted Advisor: red under 10% free storage, yellow under 20%", url: `${TA}/fault-tolerance-checks.html` },
    versioning: { source: "Trusted Advisor: yellow when bucket versioning is off", url: `${TA}/fault-tolerance-checks.html` },
    exposed: { source: "AWS Security Hub RDS.2, severity: critical. A database should not be reachable from the internet", url: "https://docs.aws.amazon.com/securityhub/latest/userguide/rds-controls.html" },
    encryption: { source: "AWS Security Hub RDS.3: a database should be encrypted at rest", url: "https://docs.aws.amazon.com/securityhub/latest/userguide/rds-controls.html" },
    errors: { source: "AWS recommended alarms: 5% errors", url: ALARMS },
    latency: { source: "The latency limit you set", url: `${WA}/framework/perf-measure.html` },
    commitment: { source: "Well-Architected COST07-BP01: commit to the floor of your steady use, not its peak", url: `${WA}/framework/cost07-bp01.html` },
    arm: { source: "AWS Fargate: 20% lower price on ARM", url: "https://aws.amazon.com/fargate/faqs/" },
    logs: { source: "CloudWatch log classes: half the ingestion price, without metric filters or Live Tail", url: "https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CloudWatch_Logs_Log_Classes.html" },
    endpoint: { source: "Amazon VPC pricing: gateway endpoints have no charge, and NAT charges for every GB", url: "https://aws.amazon.com/vpc/pricing/" },
    unconnected: { source: "Nothing in the design calls this component", url: `${CO}/view-idle-recommendations.html` },
  } satisfies Record<string, ReviewRule>,
};
