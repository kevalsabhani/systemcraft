// Counters for GET /metrics, in the Prometheus text format. In memory: they start again at zero with the process, which
// is what Prometheus and deploy/healthcheck.sh expect of a counter.
const HELP = {
  systemcraft_http_requests_total: "Requests answered, by status class and route",
  systemcraft_http_request_seconds: "Time to answer, by route",
  systemcraft_llm_calls_total: "Calls to the AI provider, by outcome (refused: the person's own key, credit or rate limit)",
  systemcraft_llm_call_seconds: "Time the AI provider took, for calls that worked",
  systemcraft_llm_errors_total: "Failed calls to the AI provider, by kind",
  systemcraft_llm_tokens_total: "Tokens used, as the spend meter counts them (cached input at its price)",
  systemcraft_ai_answers_total: "AI answers given, by feature and by who wrote them (llm, or code: template, baseline)",
  systemcraft_gate_checks_total: "AI drafts checked by the grounding gate, by result",
  systemcraft_work_ended_total: "Engine work ended early, by reason (work: too much processor time; stopped: nobody waited)",
  systemcraft_sign_ins_total: "Sign-ins, by outcome (ok; failed: the provider did not confirm it; refused: blocked, or an address that may not use this server)",
  systemcraft_trace_store_errors_total: "Trace-store calls that failed and were answered from memory, by operation",
} as const;
export type Metric = keyof typeof HELP;

/** Upper bounds in seconds. 0.3 is the target for the 95th percentile of an engine run. */
const BUCKETS: Partial<Record<Metric, number[]>> = {
  systemcraft_http_request_seconds: [0.01, 0.05, 0.1, 0.3, 1, 5, 30, 120],
  systemcraft_llm_call_seconds: [1, 2, 5, 10, 20, 40, 80, 120],
};

const values = new Map<string, number>();
const times = new Map<string, { m: Metric; labels: Record<string, string>; counts: number[]; sum: number; n: number }>();
const key = (m: string, labels: Record<string, string>) => {
  const l = Object.entries(labels).map(([k, v]) => `${k}="${v.replace(/[\\"\n]/g, "_")}"`).join(",");
  return l ? `${m}{${l}}` : m;
};

let forward: ((m: Metric, labels: Record<string, string>, by: number) => void) | null = null;
/** In a worker thread, counts go to the server's own thread, which answers /metrics. */
export const forwardMetrics = (to: typeof forward): void => { forward = to; };

/** Labels must come from a fixed set (routes, outcomes), never from user input: each new value is kept for good. */
export function count(m: Metric, labels: Record<string, string> = {}, by = 1): void {
  if (forward) return forward(m, labels, by);
  const k = key(m, labels);
  values.set(k, (values.get(k) ?? 0) + by);
}

/** One duration in seconds, kept as a Prometheus histogram. */
export function observe(m: Metric, labels: Record<string, string>, seconds: number): void {
  const bounds = BUCKETS[m] ?? [], k = key(m, labels);
  const t = times.get(k) ?? { m, labels, counts: bounds.map(() => 0), sum: 0, n: 0 };
  bounds.forEach((b, i) => { if (seconds <= b) t.counts[i]++; });
  t.sum += seconds; t.n++;
  times.set(k, t);
}

export function renderMetrics(gauges: Record<string, number> = {}): string {
  const lines: string[] = [];
  for (const m of Object.keys(HELP) as Metric[]) {
    lines.push(`# HELP ${m} ${HELP[m]}`, `# TYPE ${m} ${BUCKETS[m] ? "histogram" : "counter"}`);
    for (const t of times.values()) if (t.m === m) {
      BUCKETS[m]!.forEach((b, i) => lines.push(`${key(`${m}_bucket`, { ...t.labels, le: String(b) })} ${t.counts[i]}`));
      lines.push(`${key(`${m}_bucket`, { ...t.labels, le: "+Inf" })} ${t.n}`, `${key(`${m}_sum`, t.labels)} ${t.sum}`, `${key(`${m}_count`, t.labels)} ${t.n}`);
    }
    for (const [k, v] of values) if (k === m || k.startsWith(`${m}{`)) lines.push(`${k} ${v}`);
  }
  for (const [k, v] of Object.entries(gauges)) lines.push(`# TYPE ${k} gauge`, `${k} ${v}`);
  return lines.join("\n") + "\n";
}

export function resetMetrics(): void { values.clear(); times.clear(); }
