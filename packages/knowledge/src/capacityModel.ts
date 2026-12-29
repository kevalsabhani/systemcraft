// Model constants and the advanced profile's assumptions.
// `standard` follows the base price chart. `advanced` adds the
// labelled refinements below on top of it.

export const CAPACITY_MODEL_VERSION = "capmodel-v2";

export const STANDARD = {
  hoursPerMonth: 730,
  /** health bands on stored percentages: <70 Healthy, [70, 95] Warning, >95 Critical (F-HEALTH-01) */
  healthyBelowPct: 70,
  criticalAbovePct: 95,
  /** 1 GB = 1,000,000 KB (as in the workload table) */
  kbPerGb: 1_000_000,
  /** data sent out is priced at the chart's cdn row (F-COST-07) */
  transferPriceKey: "cdn",
} as const;

export const WORKLOAD_DEFAULTS = {
  rps: 100,
  readRatio: 0.8,
  avgPayloadKB: 2,
  peakMultiplier: 1,
  peakDurationMin: 60,
  peaksPerMonth: 4,
  completionWindowMin: 60,
  peakProvisioning: "during_peak" as const,
  includeTransferOut: false,
};

export interface Assumption { value: number; source: string; url?: string }

/** advanced profile only: each value is a labelled assumption, not part of the base price chart. */
export const ADVANCED = {
  sqlReplicaScalingEfficiency: { value: 0.5, source: "Read replicas scale reads sub-linearly (assumption)" } as Assumption,
  commitment: {
    on_demand: { value: 1, source: "On-demand list price (base price chart)" },
    ri_1y: { value: 0.64, source: "Assumed typical 1-yr Reserved/Savings Plan discount (~36%); not from the base price chart", url: "https://aws.amazon.com/savingsplans/compute-pricing/" },
    sp_3y: { value: 0.45, source: "m7g.xlarge $0.1632 → $0.074/h on a 3-yr plan (−55%)", url: "https://aws.amazon.com/savingsplans/compute-pricing/" },
    spot: { value: 0.3, source: "Assumed typical Spot discount (~70%); interruptible", url: "https://aws.amazon.com/ec2/spot/pricing/" },
  } as Record<string, Assumption>,
  sqsChunkKB: { value: 64, source: "AWS SQS pricing: each 64 KB chunk is a request; send + receive + delete", url: "https://aws.amazon.com/sqs/pricing/" } as Assumption,
  rruKB: { value: 4, source: "DynamoDB RRU = up to 4 KB", url: "https://aws.amazon.com/dynamodb/pricing/on-demand/" } as Assumption,
  wruKB: { value: 1, source: "DynamoDB WRU = up to 1 KB", url: "https://aws.amazon.com/dynamodb/pricing/on-demand/" } as Assumption,
};
