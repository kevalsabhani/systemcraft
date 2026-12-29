// SystemCraft's shared contracts.
// Older (v1) designs still load: the engine maps legacy fields when it normalises input.

/** standard: the base price chart. advanced: adds labelled refinements. production: advanced plus the charges
 *  of a real AWS bill that the chart leaves out. */
export type Profile = "standard" | "advanced" | "production";
export type EdgeMode = "sync" | "async";
/** Which requests travel on an edge. */
export type Traffic = "read" | "write" | "both";
export type Locality = "same_az" | "cross_az" | "internet";
export type Commitment = "on_demand" | "ri_1y" | "sp_3y" | "spot";
export type LatencyStat = "mean" | "p95" | "p99";
export type PeakProvisioning = "during_peak" | "always";
export type Health = "healthy" | "warning" | "critical" | "saturated_draining" | "elastic" | "no_load";
export type FigureState = "OK" | "SATURATED" | "NEVER_DRAINS" | "NOT_APPLICABLE";

export interface NodeConfig {
  /** memory cache: hit ratio 0..1 (default 0.8) */
  cacheHitRatio?: number;
  /** cache-aside drawing : the datastore this cache fronts */
  fronts?: string;
  /** advisory working set in GB */
  workingSetGB?: number;
  /** relational DB, NoSQL, object storage: GB stored (default 100) */
  storageGb?: number;
  /** worker: messages/s one replica consumes */
  consumerRatePerReplica?: number;
  /** vm, search: requests/s one replica serves (not in the chart) */
  capacityRpsPerReplica?: number;
  baseLatencyMs?: number;
  /** reliability: distinct AZs the replicas span */
  azCount?: number;
  /** a standby copy in another zone. advanced: off unless true, doubles the instance cost of a database or cache.
   *  production: on unless false */
  multiAZ?: boolean;
  /** advanced: Allen–Cunneen service-time variability */
  cs2?: number;
  perTenantRateLimit?: boolean;
  /** sensitivity analysis: multiply this node's capacity */
  capacityScale?: number;
  hasDLQ?: boolean;
  /** production: requests/s one replica of `tier` was measured to serve, in place of the chart's assumption; other
   *  tiers scale from it as the chart's do */
  measured?: { rps: number; tier: string };
  /** production: what one request makes this part do, in place of the chart's requests a second: indexed reads and
   *  write transactions on a relational database, and milliseconds of CPU time for anything else */
  work?: { reads?: number; writes?: number; cpuMs?: number };
  /** production: how latency behaved when measured. kneePct: the load (%) above which it doubled. p95, p99: as
   *  multiples of the mean */
  observedLatency?: { kneePct?: number; p95?: number; p99?: number };
  /** production, compute: database connections each replica keeps open (default 10) */
  dbConnections?: number;
  /** production, relational database: a managed connection pooler in front of it, billed per vCPU */
  pooler?: boolean;
  /** quantities a part is billed by that the traffic does not give (WAF rules, tokens per request…), by the key of its
   *  registry setting; an unset one takes the registry's default */
  units?: Record<string, number>;
  /** v1 legacy: read replicas (now tier.replicas − 1 on a relational DB) */
  readReplicas?: number;
}

export interface ArchNode {
  id: string;
  type: string;
  label?: string;
  /** replicas: on a relational DB, 1 primary + (replicas − 1) read replicas */
  tier: { instanceSize: string; replicas: number };
  commitment?: Commitment;
  entryShare?: number;
  /** what really runs, when the part is drawn as something smaller because its size has no price here or it has too many
   *  copies. It counts only while the part is still drawn as `as` says. */
  actual?: { size?: string; copies?: number; as: { instanceSize: string; replicas: number } };
  config: NodeConfig;
  position?: { x: number; y: number };
}

export interface ArchEdge {
  id?: string;
  from: string;
  to: string;
  mode: EdgeMode;
  traffic?: Traffic;
  /** requests sent per matching request handled: <1 splits, >1 fans out (default 1) */
  ratio?: number;
  locality?: Locality;
  retryRate?: number;
  /** v1 legacy fields, mapped to traffic/ratio */
  ops?: "all" | "read" | "write";
  fanout?: "replicate" | "split";
  weight?: number;
  callsPerRequest?: number;
}

export interface Workload {
  /** normal rate, requests/s */
  rps: number;
  /** share of requests that are reads, 0..1 */
  readRatio: number;
  avgPayloadKB: number;
  peakMultiplier?: number;
  peakDurationMin?: number;
  peaksPerMonth?: number;
  completionWindowMin?: number;
  peakProvisioning?: PeakProvisioning;
  /** default: off, or on in the production profile */
  includeTransferOut?: boolean;
  /** production profile: KB logged per request by each service that handles it (default 0.5) */
  logKbPerRequest?: number;
  /** v1 legacy: peak hours per day (mapped to 30 peaks a month of that length) */
  peakHoursPerDay?: number;
}

export interface Constraints {
  /** null = no budget set (check not applicable) */
  budgetMonthlyUSD: number | null;
  /** null = no latency limit set */
  maxLatencyMs: number | null;
  latencyStat?: LatencyStat;
  /** target utilisation: 0.95 (default) or 0.70 */
  maxUtilisation?: number;
  /** FEASIBLE also requires RESILIENT */
  requireN1?: boolean;
}

export interface LineItem { priceId: string; quantity: number; note?: string }

export interface Architecture {
  /** the format of the file (SCHEMA_VERSION in the knowledge package); a design without one is format 1 */
  schemaVersion?: number;
  id: string;
  name?: string;
  version?: number;
  nodes: ArchNode[];
  edges: ArchEdge[];
  lineItems?: LineItem[];
  workload: Workload;
  constraints: Constraints;
  profile: Profile;
  priceBookVersion: string;
  capacityModelVersion: string;
  multiTenant?: boolean;
  /** production profile: the day (YYYY-MM-DD) whose way of billing counts, for a change AWS has announced. Without it, the day the
   *  prices were last checked. Prices themselves are always the ones last read. */
  priceDate?: string;
  /** production profile: account quotas raised by AWS above their defaults */
  quotas?: Partial<Record<QuotaKey, number>>;
}

export interface Load { read: number; write: number }

/** A figure: value + provenance. Figure id and state; formula, inputs, source and runId. */
export interface PValue {
  /** figure id, e.g. node.db1.utilisation, total.cost, path.worst.latency */
  id?: string;
  /** stored value (rounded to the unit's scale); null when state is not OK */
  value: number | null;
  unit: string;
  state?: FigureState;
  formulaId?: string;
  formula: string;
  inputs: Record<string, number | string>;
  source: string;
  sourceUrl?: string;
  runId: string;
  nodeId?: string;
  approximate?: boolean;
  flags?: string[];
}

export interface ValidationIssue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
  fix?: string;
}

export interface ChannelLoad { readSync: number; writeSync: number; readBuffered: number; writeBuffered: number }

export interface NodeResult {
  nodeId: string;
  type: string;
  label: string;
  tierId: string;
  replicas: number;
  trait: string;
  latencyLaw: string;
  onRequestPath: boolean;
  reached: boolean;
  channels: ChannelLoad;
  loadPeak: Load;
  loadNormal: Load;
  totalRps: PValue;
  capacity: PValue | null;
  ceiling: PValue | null;
  /** all load offered at peak (sync + buffered), percent */
  utilisation: PValue | null;
  utilisationSync: PValue | null;
  utilisationBuffered: PValue | null;
  utilisationNormal: PValue | null;
  utilisationServed: PValue | null;
  health: Health;
  healthBasis: "peak_utilisation" | "drain_time" | "no_capacity_limit" | "no_load";
  backlog?: PValue;
  drainMinutes?: PValue;
  lag?: PValue;
  latency: PValue;
  monthlyCost: PValue;
  costAlways: number;
  costDuringPeak: number;
  normalReplicas?: PValue;
  requestsMonth?: PValue;
  flags: string[];
  bindingNote?: string;
}

export interface EdgeResult { from: string; to: string; key: string; rps: PValue; load: Load; mode: EdgeMode; traffic: Traffic; ratio: number; live: boolean; backEdge: boolean }

export interface CostLine {
  id: string;
  nodeId?: string;
  priceId: string;
  description: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  cost: PValue;
  costAlways: number;
  costDuringPeak: number;
}

export type Verdict = "FEASIBLE" | "INFEASIBLE" | "INVALID";
export type CheckId = "capacity" | "drain" | "budget" | "latency" | "limits";

/** Account quotas AWS raises on request. A design can carry the values its account has been granted. */
export type QuotaKey = "api_requests" | "function_concurrency" | "table_read_units" | "table_write_units";

/** production profile: one AWS limit and how much of it the design uses at peak */
export interface LimitUse {
  id: string;
  nodeIds: string[];
  label: string;
  used: PValue;
  limit: number;
  unit: string;
  usedPct: number;
  passed: boolean;
  /** the limit in one sentence, with the design's use of it */
  statement: string;
  /** true when no tier or replica count changes it */
  sizeIndependent: boolean;
  /** set when AWS raises the limit on request */
  quota?: QuotaKey;
  sourceUrl: string;
}

export interface Check {
  id: CheckId;
  passed: boolean;
  state: "OK" | "NOT_APPLICABLE";
  limiting: { nodeId?: string; figure: string; value: number | null; limit: number | null } | null;
  message: string;
}

export interface EngineResult {
  runId: string;
  runHash: string;
  resultDigest: string;
  engineVersion: string;
  modelVersion: string;
  profile: Profile;
  priceBookVersion: string;
  capacityModelVersion: string;
  issues: ValidationIssue[];
  nodes: NodeResult[];
  edges: EdgeResult[];
  costLines: CostLine[];
  /** total.cost under the workload's billing mode */
  monthlyCost: PValue;
  costAlways: PValue;
  costDuringPeak: PValue;
  transfer?: { gb: PValue; cost: PValue };
  /** production profile: traffic between Availability Zones, in GB times the number of billed sides */
  crossZone?: { gb: PValue; cost: PValue };
  costRange?: { low: PValue; high: PValue };
  latency: {
    /** path.worst.latency */
    mean: PValue;
    expected: PValue;
    p95: PValue;
    p99: PValue;
    criticalPath: string[];
    budgetShare: { nodeId: string; ms: number; share: number }[];
  };
  checks: Check[];
  /** production profile only, fullest first */
  limits?: LimitUse[];
  verdict: Verdict;
  feasibility: {
    utilisationOk: boolean;
    drainOk: boolean;
    latencyOk: boolean;
    budgetOk: boolean;
    reasons: string[];
    bindingNodeIds: string[];
    peakRps: PValue;
    latencyUsed: PValue;
  };
  reliability: {
    availability: PValue;
    spofNodeIds: string[];
    resilient: boolean | null;
    resilienceNotes: string[];
    /** the parts that the design does not survive losing one copy of */
    fragileNodeIds?: string[];
    noisyNeighbourNodeIds: string[];
  };
  /** every figure, by figure id */
  figures: Record<string, PValue>;
  selfChecks: { loadBalance: boolean; costsSum: boolean; notes: string[] };
}

export interface FigureDiff { figure: string; a: number | null; b: number | null; unit: string; delta: number | null; ratioPct: number | null; direction: "up" | "down" | "same" | "n/a" }

export interface ComparisonResult {
  cmpId: string;
  a: EngineResult;
  b: EngineResult;
  cost: { a: PValue; b: PValue; delta: PValue; deltaPct: PValue };
  latency: { a: PValue; b: PValue; delta: PValue; deltaPct: PValue };
  peakCapacityHeadroom: { a: PValue; b: PValue };
  healthChanges: { nodeId: string; from: Health; to: Health }[];
  checkChanges: { id: CheckId; from: boolean; to: boolean }[];
  verdictChanged: boolean;
  /** every figure present in both runs whose value moved  */
  diffs: FigureDiff[];
}

// ---------- Mutations ----------
export type Mutation =
  | { kind: "set_tier"; node: string; tier: string }
  | { kind: "set_replicas"; node: string; replicas: number }
  | { kind: "set_setting"; node: string; key: keyof NodeConfig; value: number | boolean | string }
  /** one figure inside a setting that has several; null puts it back to its default */
  | { kind: "set_figure"; node: string; key: "units" | "work" | "observedLatency"; field: string; value: number | null }
  | { kind: "set_edge"; edge: string; mode?: EdgeMode; traffic?: Traffic; ratio?: number }
  | { kind: "add_node"; node: ArchNode }
  | { kind: "remove_node"; node: string }
  | { kind: "add_edge"; edge: ArchEdge }
  | { kind: "remove_edge"; edge: string }
  | { kind: "insert_cache"; before: string }
  | { kind: "insert_queue"; edge: string }
  | { kind: "swap_type"; node: string; toType: string }
  | { kind: "bypass_node"; node: string }
  | { kind: "set_workload"; key: keyof Workload | keyof Constraints; value: number | string | boolean | null };

// ---------- Sizer ----------
export type SizerMode = "optimise" | "repair" | "vertical" | "horizontal" | "node";
export type SizerClaim = "proven_minimum" | "best_found" | "proven_infeasible" | "not_found";

export interface SizerResult {
  architecture: Architecture | null;
  mutations: Mutation[];
  cost: number | null;
  lowerBound: number | null;
  claim: SizerClaim;
  certificate?: { kind: "capacity" | "budget" | "latency" | "limits"; node?: string; figure: string; statement: string };
  evaluations: number;
}

// ---------- Architect ----------
export type ConstraintKind = "require_strong_consistency" | "require_sync_response" | "avoid_cold_start" | "avoid_high_lock_in" | "limit_ops_effort" | "keep_component";
export interface QualConstraint { kind: ConstraintKind; node: string; reason?: string }
export type DecisionCode = "KEPT_BEST" | "KEPT_CLOSEST" | "NOT_CHEAPER" | "OVER_BUDGET" | "OVER_LATENCY" | "OVER_AWS_LIMIT" | "CAPACITY_INFEASIBLE" | "NOT_FOUND" | "BREAKS_CONSTRAINT" | "NEEDS_CONFIRMATION" | "ILLEGAL_STEP" | "DUPLICATE_TOPOLOGY" | "BASE";

export interface LedgerStep {
  step: number;
  round: number;
  source: "base" | "deterministic" | "llm";
  plan: string[];
  sizing: string;
  sizerClaim: SizerClaim | null;
  runId: string | null;
  totalCost: number | null;
  totalCostAlways: number | null;
  verdict: Verdict | null;
  failedChecks: CheckId[];
  decision: DecisionCode;
  reason: string;
  /** LLM plans only: how many of the plan's direction predictions (figure up / down / same) the engine confirmed (M10b) */
  predictions?: { total: number; confirmed: number };
}

export interface ArchitectResult {
  verdict: "FEASIBLE" | "INFEASIBLE";
  proof: "none" | "workload";
  stoppedBy: "workload_test" | "no_improving_move" | "round_limit" | "candidate_limit" | "evaluation_limit";
  candidatesChecked: number;
  /** designs tried with a further change on top of another, besides the candidates */
  pairsChecked?: number;
  best: Architecture | null;
  bestResult: EngineResult | null;
  bestStep: number | null;
  start: EngineResult;
  limiting?: { check: CheckId; figure: string; value: number | null; limit: string | null; component: string | null; componentFigure?: string; componentValue?: number | null };
  ledger: LedgerStep[];
  changes: string[];
  label: string;
  explanation: string;
  /** what the reader must know about the answer (an assumption not confirmed, a queue ahead of a strongly consistent store) */
  notes: string[];
  baseline: { architecture: Architecture | null; result: EngineResult | null; label: string };
  evaluations: number;
}

// ---------- Compatibility: OptimizerResult = Architect result ----------
export type OptimizerResult = ArchitectResult;

// ---------- AI grounding ----------
export interface ProposedChange {
  kind: "set_tier" | "set_replicas" | "swap_type" | "insert_cache" | "insert_queue" | "bypass_node" | "note";
  nodeId?: string;
  value?: string;
  description: string;
}

export interface AiAnswer { prose: string; changes: ProposedChange[] }

export interface GroundingCheck {
  ok: boolean;
  violations: { token: string; index: number; kind: "numeral" | "symbol" | "number_word" | "unknown_word" | "verdict_word" | "unknown_ref" | "too_long" | "recommendation" | "link" | "meaning"; rule?: string }[];
  rendered?: string;
}
export * from "./api";
