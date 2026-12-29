import type { EngineResult } from "@systemcraft/shared";
import type { GoldenCase } from "./cases";

/** Returns a list of mismatches (empty = pass). Shared with the eval runner. */
export function checkGolden(g: GoldenCase, r: EngineResult): string[] {
  const bad: string[] = [];
  const eq = (what: string, got: unknown, want: unknown) => { if (got !== want) bad.push(`${what}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
  const e = g.expect;
  if (e.verdict) eq("verdict", r.verdict, e.verdict);
  if (e.cost !== undefined) eq("total.cost", r.monthlyCost.value, e.cost);
  if (e.costAlways !== undefined) eq("total.cost.always", r.costAlways.value, e.costAlways);
  if (e.costDuringPeak !== undefined) eq("total.cost.during_peak", r.costDuringPeak.value, e.costDuringPeak);
  if (e.worst !== undefined) eq("path.worst.latency", r.latency.mean.value, e.worst);
  if (e.p95 !== undefined) eq("path.worst.latency.p95", r.latency.p95?.value, e.p95);
  if (e.p99 !== undefined) eq("path.worst.latency.p99", r.latency.p99?.value, e.p99);
  for (const [id, v] of Object.entries(e.lines ?? {})) eq(`cost line ${id}`, r.costLines.find((l) => l.id === id)?.cost.value, v);
  if (e.worstState) eq("path.worst.latency state", r.latency.mean.state, e.worstState);
  if (e.expected !== undefined) eq("path.expected.latency", r.latency.expected.value, e.expected);
  if (e.availability !== undefined) eq("availability", r.reliability.availability.value, e.availability);
  if (e.resilient !== undefined) eq("resilient", r.reliability.resilient, e.resilient);
  if (e.transfer !== undefined) eq("total.cost.transfer", r.transfer?.cost.value, e.transfer);
  if (e.criticalPath) eq("worst path", r.latency.criticalPath.join(","), e.criticalPath.join(","));
  if (e.failed) eq("failed checks", r.checks.filter((c) => !c.passed).map((c) => c.id).join(","), e.failed.join(","));
  for (const code of e.issues ?? []) if (!r.issues.some((i) => i.code === code)) bad.push(`missing diagnostic ${code}`);
  for (const [id, ne] of Object.entries(e.nodes ?? {})) {
    const n = r.nodes.find((x) => x.nodeId === id);
    if (!n) { bad.push(`no node ${id}`); continue; }
    if (ne.load !== undefined) eq(`${id}.load`, n.totalRps.value, ne.load);
    if (ne.us !== undefined) eq(`${id}.utilisation.sync`, n.utilisationSync?.value, ne.us);
    if (ne.ub !== undefined) eq(`${id}.utilisation.buffered`, n.utilisationBuffered?.value, ne.ub);
    if (ne.u === null) eq(`${id}.utilisation`, n.utilisation, null);
    else if (ne.u !== undefined) eq(`${id}.utilisation`, n.utilisation?.value, ne.u);
    if (ne.health) eq(`${id}.health`, n.health, ne.health);
    if (ne.latency !== undefined) eq(`${id}.latency`, n.latency.value, ne.latency);
    if (ne.latencyState) eq(`${id}.latency state`, n.latency.state, ne.latencyState);
    if (ne.cost !== undefined) eq(`${id}.cost`, n.monthlyCost.value, ne.cost);
    if (ne.tier) eq(`${id}.tier`, n.tierId, ne.tier);
    if (ne.replicas !== undefined) eq(`${id}.replicas`, n.replicas, ne.replicas);
    if (ne.normalReplicas !== undefined) eq(`${id}.replicas.normal`, n.normalReplicas?.value, ne.normalReplicas);
    if (ne.backlog !== undefined) eq(`${id}.backlog.peak`, n.backlog?.value, ne.backlog);
    if (ne.drain !== undefined) eq(`${id}.drain.minutes`, n.drainMinutes?.value, ne.drain);
    if (ne.lag !== undefined) eq(`${id}.lag.peak`, n.lag?.value, ne.lag);
    if (ne.requestsMonth !== undefined) eq(`${id}.requests.month`, n.requestsMonth?.value, ne.requestsMonth);
    for (const [comp, v] of Object.entries(ne.costComponents ?? {})) eq(`${id}.cost.${comp}`, r.figures[`node.${id}.cost.${comp}`]?.value, v);
  }
  if (r.verdict !== "INVALID") {
    if (!r.selfChecks.costsSum) bad.push(`costs do not sum: ${r.selfChecks.notes.join("; ")}`);
    if (!r.selfChecks.loadBalance) bad.push(`load balance: ${r.selfChecks.notes.join("; ")}`);
  }
  return bad;
}

