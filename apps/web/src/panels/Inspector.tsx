import type { ArchEdge, ArchNode, Commitment, EdgeMode, NodeConfig, Traffic } from "@systemcraft/shared";
import { getPrice, getType, PRODUCTION, PRODUCTION_TYPES, pricingRules, vcpusOf } from "@systemcraft/knowledge";
import { cpuCapacity, edgeId, resolveTier, tierName, workCpuMs } from "@systemcraft/engine";
import { removeElements, select, updateEdge, updateNode, useStore } from "../store";
import { Field, NumInput, Select, Toggle, Badge } from "../components/ui";
import { Block, Disclosure, Meter, Muted, Segmented } from "../components/kit";
import { Icon, RoleIcon } from "../components/Icon";
import { Num } from "../components/Num";
import { Help, type HelpTopic } from "../help";
import { FixThisPart } from "../components/FixCard";
import { besideCache, failsText, healthStyle, limitNodeIds, limitReasons, plainEdges, plainNames, tierLabel, unfinished } from "../format";

export function Inspector() {
  const sel = useStore((s) => s.selection);
  const arch = useStore((s) => s.arch);
  if (!sel) {
    return (
      <div className="p-6 text-sm text-slate-600">
        Select a component or a connection on the canvas to edit it. The figures update with every change.
      </div>
    );
  }
  if (sel.kind === "node") {
    const n = arch.nodes.find((x) => x.id === sel.id);
    return n ? <NodeInspector n={n} /> : null;
  }
  const e = arch.edges.find((x) => edgeId(x) === sel.key);
  return e ? <EdgeInspector e={e} /> : null;
}

function Row({ k, help, children }: { k: string; help?: HelpTopic; children: React.ReactNode }) {
  return <><span className="inline-flex items-center text-slate-600">{k}{help && <Help topic={help} />}</span><span className="text-right text-slate-800">{children}</span></>;
}

function MiniStat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg bg-slate-50 px-2.5 py-2">
      <div className="truncate text-[11px] text-slate-600">{label}</div>
      <div className="mt-0.5 truncate text-[13px] font-semibold text-slate-900 tabular-nums">{children}</div>
    </div>
  );
}

function Header({ icon, title, subtitle, onDelete, editable }: { icon: React.ReactNode; title: React.ReactNode; subtitle: React.ReactNode; onDelete: () => void; editable?: boolean }) {
  return (
    <div className="flex items-start gap-3">
      {icon}
      <div className="min-w-0 flex-1">
        {title}
        <div className={`truncate text-xs text-slate-600 ${editable ? "px-1" : ""}`}>{subtitle}</div>
      </div>
      <button className="rounded-lg p-1.5 text-slate-600 hover:bg-rose-50 hover:text-rose-700" onClick={onDelete} title="Delete" aria-label="Delete">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
      </button>
    </div>
  );
}

function NodeInspector({ n }: { n: ArchNode }) {
  const profile = useStore((s) => s.arch.profile);
  const multiTenant = useStore((s) => !!s.arch.multiTenant);
  // while a scenario is on the canvas, the panel shows the scenario's figures too, never the design's beside them
  const overlay = useStore((s) => s.overlay);
  const designResult = useStore((s) => s.result);
  const result = overlay?.result ?? designResult;
  const t = getType(n.type);
  const res = result.nodes.find((r) => r.nodeId === n.id);
  const issues = result.issues.filter((i) => i.nodeId === n.id);
  const isLimit = limitNodeIds(result).has(n.id);
  /** over its own limit, whether or not another part is further over */
  const over = isLimit || res?.health === "critical";
  const arch = useStore((s) => s.arch);
  /** the design must survive losing a copy, and does not survive losing one of this part */
  const fragile = !!(overlay?.arch ?? arch).constraints.requireN1 && result.reliability.resilient === false && !!result.reliability.fragileNodeIds?.includes(n.id);
  const set = (fn: (x: ArchNode) => void) => updateNode(n.id, fn);
  const setCfg = <K extends keyof ArchNode["config"]>(k: K, v: ArchNode["config"][K] | undefined) =>
    set((x) => { if (v === undefined || v === "") delete x.config[k]; else x.config[k] = v; });
  if (!t) return <div className="p-4 text-sm text-red-600">Unknown component type '{n.type}'.</div>;
  const tierRow = resolveTier(n.tier.instanceSize);
  // the size controls edit the design, so they show its own size
  const replicas = designResult.nodes.find((r) => r.nodeId === n.id)?.replicas ?? n.tier.replicas;
  // a part no request reaches is not "healthy", it is not in use yet
  const idle = !!res && res.totalRps.value === 0;
  const hs = idle ? { ...healthStyle("elastic"), label: "No request reaches it" } : healthStyle(res?.health);

  const util = res?.utilisation?.value != null ? res.utilisation.value / 100 : null;
  const settings = t.pricing.some((r) => "setting" in r) || t.settings.hitRatio !== undefined || t.settings.storageGb !== undefined || t.capacity === "consumer" || t.capacity === "user" || multiTenant || t.trait === "buffer" || profile !== "standard";

  return (
    <div className="pb-4">
      <Block>
        <Header
          editable
          icon={<RoleIcon role={t.role} size={40} />}
          title={<input className="w-full rounded-md border border-transparent bg-transparent px-1 text-base font-semibold text-slate-900 hover:border-slate-200 focus:border-indigo-400 focus:outline-none" value={n.label ?? ""} placeholder={n.id} onChange={(e) => set((x) => { x.label = e.target.value || undefined; })} aria-label="Name" />}
          subtitle={<>{t.referenceUrl && <><a className="whitespace-nowrap text-indigo-700 underline decoration-dotted underline-offset-2 hover:text-indigo-900" href={t.referenceUrl} target="_blank" rel="noreferrer noopener" title={`Official pricing: ${t.referenceUrl}`}>AWS pricing ↗</a> · </>}{t.label} · {t.example}</>}
          onDelete={() => removeElements([n.id], [])}
        />
        {overlay && <p data-testid="inspector-scenario" className="mt-3 rounded-lg bg-violet-50 px-3 py-2 text-xs leading-relaxed text-violet-900">Figures for <b>{overlay.label}</b>. The size below is your design's.</p>}
        {res && (
          <div className="mt-4">
            <div className="flex items-baseline justify-between">
              <span className={`inline-flex items-center gap-1.5 text-[13px] font-medium ${hs.text}`}><span className={`h-2 w-2 rounded-full ${hs.bar}`} />{hs.label}{isLimit && <span className="ml-1 rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">{limitReasons(result).get(n.id)}</span>}</span>
              <span className="text-xs text-slate-600">{res.utilisation ? <><b className="text-slate-900"><Num pv={res.utilisation} /></b> utilized at peak</> : "no capacity limit"}</span>
            </div>
            {util !== null && <Meter value={util} className="mt-2 !h-2" />}
            <div className="mt-3 grid grid-cols-3 gap-2">
              <MiniStat label="Peak traffic"><Num pv={res.totalRps} /></MiniStat>
              <MiniStat label="Latency">{res.onRequestPath ? <Num pv={res.latency} /> : <span className="font-normal text-slate-600">off path</span>}</MiniStat>
              <MiniStat label="Cost"><Num pv={res.monthlyCost} /></MiniStat>
            </div>
            {!isLimit && over && <p className="mt-2.5 text-xs leading-relaxed text-rose-800">{(res.utilisation?.value ?? 0) >= 100 ? "This component is over capacity too." : "This component is over the 95% that the checks allow."} It has to be fixed as well as the worst one.</p>}
            {over && (!overlay || overlay.editable) && <FixThisPart arch={overlay?.arch ?? arch} nodeId={n.id} label={n.label ?? n.id} />}
          </div>
        )}
        {res && !over && fragile && <p data-testid="fragile-part" className="mt-2.5 rounded-lg bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-900"><b className="font-semibold">The design does not survive losing a replica of this component.</b> {result.reliability.spofNodeIds.includes(n.id) ? "It is the only replica. Add a second one." : "The remaining replicas would be over capacity or too slow. Add one."}</p>}
        {res && !over && !fragile && result.verdict === "INFEASIBLE" && !unfinished(result, arch) && <p className="mt-2.5 text-xs text-slate-600">This component is within its limits, but the design {failsText(result).replace(/^[FD]/, (x) => x.toLowerCase())} <button className="font-medium text-indigo-700 hover:underline" onClick={() => select(null)}>See why</button></p>}
        {issues.map((i, k) => (
          <div key={k} className={`mt-2.5 rounded-lg px-3 py-2 text-xs leading-relaxed ${i.severity === "error" ? "bg-rose-50 text-rose-800" : i.severity === "warning" ? "bg-amber-50 text-amber-900" : "bg-slate-50 text-slate-600"}`}>
            {plainNames(i.message, arch.nodes)}{i.fix && <span className="mt-0.5 block text-emerald-700">Fix: {i.fix}</span>}
          </div>
        ))}
      </Block>

      <div className="mx-4 border-t border-slate-200" />
      <Block title="Size">
        <div className="space-y-3">
          <Field label="Instance size" hint={profile === "production" && PRODUCTION_TYPES[t.id]?.unlimited ? "AWS scales it" : getPrice(tierRow)?.capacityRps ? `${getPrice(tierRow)!.capacityRps} requests/s each` : undefined}>
            <Select
              className="w-full"
              value={t.tiers.includes(tierRow) ? tierRow : n.tier.instanceSize}
              onChange={(v) => set((x) => { x.tier.instanceSize = v; })}
              options={[
                ...(!t.tiers.includes(tierRow) ? [{ value: n.tier.instanceSize, label: `${n.tier.instanceSize} (unknown)` }] : []),
                ...t.tiers.map((id) => { const p = getPrice(id); return { value: id, label: p ? (p.per === "dollar" ? `${tierLabel(id)}, billed by its provider` : `${tierLabel(id)}, $${p.price}/${p.per === "instance-month" ? "mo" : p.per}`) : tierName(id) }; }),
              ]}
            />
          </Field>
          <Field label="Replicas" help="replicas" hint={`1 to ${t.maxReplicas}`}>
            <div className="flex w-max items-center rounded-lg border border-slate-200 bg-white">
              <button className="px-2.5 py-1 text-slate-600 hover:text-slate-900 disabled:opacity-30" disabled={t.maxReplicas === 1 || replicas <= 1} onClick={() => set((x) => { x.tier.replicas = Math.max(1, replicas - 1); delete x.config.readReplicas; })} aria-label="Remove one">−</button>
              <span className="w-7 text-center text-sm font-medium tabular-nums">{replicas}</span>
              <button className="px-2.5 py-1 text-slate-600 hover:text-slate-900 disabled:opacity-30" disabled={t.maxReplicas === 1 || replicas >= t.maxReplicas} onClick={() => set((x) => { x.tier.replicas = Math.min(t.maxReplicas, replicas + 1); delete x.config.readReplicas; })} aria-label="Add one">+</button>
            </div>
          </Field>
        </div>
        {t.replica && <Muted className="mt-1.5">The first replica takes the writes. {replicas === 1 ? "Any more" : replicas === 2 ? "The other" : `The other ${replicas - 1}`} serve{replicas === 2 ? "s" : ""} reads only.</Muted>}
      </Block>

      {settings && (
        <>
          <div className="mx-4 border-t border-slate-200" />
          <Block title="Settings">
            {t.settings.hitRatio !== undefined && (
              <Field label="Cache hit ratio" help="hitRatio" hint={t.settings.hitRatio ? "0 to 1, an assumption" : "share of reads it answers itself, 0 to 1"}>
                <NumInput value={n.config.cacheHitRatio} min={0} max={1} step={0.05} allowEmpty placeholder={`${t.settings.hitRatio}`} onChange={(v) => setCfg("cacheHitRatio", v)} />
              </Field>
            )}
            {besideCache(arch, n.id).length > 0 && (
              <Field label="Answers reads for" help="fronts" warn={!n.config.fronts ? "Not set: it takes no reads off any component." : undefined}>
                <Select<string> value={n.config.fronts ?? ""} options={[{ value: "", label: "Nothing" }, ...besideCache(arch, n.id).map((x) => ({ value: x.id, label: x.label ?? x.id }))]} onChange={(v) => setCfg("fronts", v || undefined)} />
              </Field>
            )}
            {t.settings.storageGb !== undefined && (
              <Field label="Stored data (GB)">
                <NumInput value={n.config.storageGb} min={0} max={1_000_000} allowEmpty placeholder={`${t.settings.storageGb}`} onChange={(v) => setCfg("storageGb", v)} />
              </Field>
            )}
            {pricingRules(t, profile, arch.priceDate).map((r) => "setting" in r && (
              <Field key={r.setting.key} label={r.setting.label} hint={n.config.units?.[r.setting.key] === undefined ? "assumed" : undefined}>
                <NumInput value={n.config.units?.[r.setting.key]} min={0} allowEmpty placeholder={`${r.setting.default}`}
                  onChange={(v) => { const { [r.setting.key]: _old, ...rest } = n.config.units ?? {}; const next = v === undefined ? rest : { ...rest, [r.setting.key]: v }; setCfg("units", Object.keys(next).length ? next : undefined); }} />
              </Field>
            ))}
            {t.capacity === "consumer" && (
              <Field label="Messages per second, per replica" help="capacity" warn={!(n.config.consumerRatePerReplica! > 0) ? "Without it the worker has no capacity limit." : undefined}>
                <NumInput value={n.config.consumerRatePerReplica} min={0} allowEmpty onChange={(v) => setCfg("consumerRatePerReplica", v)} />
              </Field>
            )}
            {t.capacity === "user" && (
              <Field label="Requests per second, per replica" help="capacity" hint="not in the price chart" warn={!(n.config.capacityRpsPerReplica! > 0) && !t.documentedCapacity ? "Without it this component has no capacity limit." : undefined}>
                <NumInput value={n.config.capacityRpsPerReplica} min={0} allowEmpty placeholder={t.documentedCapacity && `${t.documentedCapacity.value}`} onChange={(v) => setCfg("capacityRpsPerReplica", v)} />
              </Field>
            )}
            {profile === "production" && t.capacity === "chart_tier" && !PRODUCTION_TYPES[t.id]?.unlimited && (
              <Field label="Measured capacity (req/s per replica)" help="measuredCapacity" hint={n.config.measured ? `measured on ${tierLabel(n.config.measured.tier)}` : `chart: ${getPrice(tierRow)?.capacityRps ?? "none"}`}>
                <NumInput value={n.config.measured?.rps} min={0} allowEmpty placeholder="none" onChange={(v) => setCfg("measured", v ? { rps: v, tier: tierRow } : undefined)} />
              </Field>
            )}
            {profile === "production" && PRODUCTION_TYPES[t.id]?.work && !n.config.measured && <WorkFields kind={PRODUCTION_TYPES[t.id]!.work!} work={n.config.work} row={getPrice(tierRow)?.size ?? ""} onChange={(w) => setCfg("work", w)} />}
            {profile === "production" && n.config.observedLatency && (
              <div className="flex items-center justify-between gap-2 text-xs text-slate-600">
                <span>Measured latency{n.config.observedLatency.kneePct !== undefined && <>: doubles above {n.config.observedLatency.kneePct}% load</>}{n.config.observedLatency.p99 !== undefined && <>, p99 is {n.config.observedLatency.p99}× the mean</>}</span>
                <button type="button" className="shrink-0 font-medium text-indigo-700 hover:underline" onClick={() => setCfg("observedLatency", undefined)}>Forget</button>
              </div>
            )}
            {profile === "production" && PRODUCTION_TYPES[t.id]?.connects === "pool" && (
              <Field label="Database connections per replica" help="dbConnections">
                <NumInput value={n.config.dbConnections} min={0} step={1} allowEmpty placeholder={`${PRODUCTION.dbConnections.value}`} onChange={(v) => setCfg("dbConnections", v)} />
              </Field>
            )}
            {profile === "production" && PRODUCTION_TYPES[t.id]?.acceptsConnections && <Toggle label="Connection pooler" checked={!!n.config.pooler} onChange={(v) => setCfg("pooler", v || undefined)} help="pooler" />}
            {profile !== "standard" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field help="zones" label="Zones">
                    <NumInput value={n.config.azCount} min={1} step={1} allowEmpty onChange={(v) => setCfg("azCount", v === undefined ? undefined : Math.round(v))} />
                  </Field>
                  <Field help="commitment" label="Pricing">
                    <Select<Commitment>
                      value={n.commitment ?? "on_demand"}
                      onChange={(v) => set((x) => { if (v === "on_demand") delete x.commitment; else x.commitment = v; })}
                      options={[{ value: "on_demand", label: "On-demand" }, { value: "ri_1y", label: "1-yr reserved" }, { value: "sp_3y", label: "3-yr savings plan" }, { value: "spot", label: "Spot" }]}
                    />
                  </Field>
                </div>
                {profile === "production"
                  ? PRODUCTION_TYPES[t.id]?.standby && <Toggle help="standby" label="Standby in another zone" checked={n.config.multiAZ !== false} onChange={(v) => setCfg("multiAZ", v ? undefined : false)} hint={PRODUCTION_TYPES[t.id]!.standby === "primary" ? "bills a second instance and its storage" : "bills a second node when there is only one"} />
                  : t.stateful && <Toggle help="standby" label="Multi-AZ standby" checked={!!n.config.multiAZ} onChange={(v) => setCfg("multiAZ", v || undefined)} hint="doubles instance cost" />}
              </>
            )}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {multiTenant && <Toggle help="rateLimit" label="Per-tenant rate limit" checked={!!n.config.perTenantRateLimit} onChange={(v) => setCfg("perTenantRateLimit", v || undefined)} />}
              {t.trait === "buffer" && <Toggle help="deadLetter" label="Dead-letter queue" checked={!!n.config.hasDLQ} onChange={(v) => setCfg("hasDLQ", v || undefined)} />}
            </div>
          </Block>
        </>
      )}

      {res && (
        <Block className="!py-1">
          <Disclosure label="Additional metrics">
            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              <Row k="Capacity">{res.capacity ? <Num pv={res.capacity} /> : "no limit"}</Row>
              {res.utilisationSync && <Row help="directQueued" k="Direct / queued utilization"><span><Num pv={res.utilisationSync} /> / <Num pv={res.utilisationBuffered} /></span></Row>}
              {res.utilisationNormal && <Row k="Utilization at normal traffic"><Num pv={res.utilisationNormal} /></Row>}
              {res.backlog && <Row help="backlog" k="Peak backlog"><Num pv={res.backlog} /></Row>}
              {res.drainMinutes && <Row help="drain" k="Drain time"><Num pv={res.drainMinutes} /></Row>}
              {res.lag && <Row help="lag" k="Lag"><Num pv={res.lag} /></Row>}
              {res.normalReplicas && t.scalesOnDemand && <Row k="Replicas off-peak"><Num pv={res.normalReplicas} /></Row>}
              {res.requestsMonth && <Row k="Requests a month"><Num pv={res.requestsMonth} /></Row>}
                            <Row k="ID"><code className="text-[11px]">{n.id}</code></Row>
            </div>
            {res.bindingNote && <Muted className="mt-2">{res.bindingNote}</Muted>}
            {res.flags.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{res.flags.map((f) => <Badge key={f} tone="amber">{f}</Badge>)}</div>}
            {t.capacity === "elastic" && <Muted className="mt-2">No capacity limit in the chart: this component adds cost and latency but never limits capacity.{profile === "production" && " AWS's own limits are checked separately."}</Muted>}
            {!t.core && <Muted className="mt-1">This component type is not in the built-in price chart. Its settings start from assumptions, so check them.</Muted>}
          </Disclosure>
        </Block>
      )}
    </div>
  );
}

function EdgeInspector({ e }: { e: ArchEdge }) {
  const key = edgeId(e);
  const res = useStore((s) => (s.overlay?.result ?? s.result).edges.find((x) => x.key === key));
  const profile = useStore((s) => s.arch.profile);
  const arch = useStore((s) => s.arch);
  const allIssues = useStore((s) => s.result.issues);
  const issues = allIssues.filter((i) => i.edgeId === key || i.edgeId === `${e.from}->${e.to}` || i.edgeId === e.id);
  const traffic: Traffic = res?.traffic ?? e.traffic ?? (e.ops === "read" ? "read" : e.ops === "write" ? "write" : "both");
  const ratio = res?.ratio ?? e.ratio ?? e.callsPerRequest ?? 1;
  // edits write today's form and drop the old fields (ops/fanout/weight/callsPerRequest), keeping the effective values
  const set = (fn: (x: ArchEdge) => void) => updateEdge(key, (x) => {
    x.traffic = traffic; x.ratio = ratio;
    delete x.ops; delete x.fanout; delete x.weight; delete x.callsPerRequest;
    x.id = key;
    fn(x);
  });
  const name = (id: string) => arch.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <div className="pb-4">
      <Block>
        <Header
          icon={<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600"><Icon name="back" size={18} className="rotate-180" /></span>}
          title={<div className="truncate text-base font-semibold text-slate-900">{name(e.from)} → {name(e.to)}</div>}
          subtitle={<>Connection · {e.mode === "async" ? "queued (async)" : "direct call (sync)"}</>}
          onDelete={() => removeElements([], [key])}
        />
        {res && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-[13px]"><span className="text-xs text-slate-600">Load at peak </span><b className="tabular-nums"><Num pv={res.rps} /></b></span>
            {!res.live && <Badge tone="amber">carries no load</Badge>}
            {res.backEdge && <Badge tone="amber">closes a cycle</Badge>}
          </div>
        )}
        {issues.map((i, k) => <div key={k} className="mt-2.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{plainEdges(plainNames(i.message, arch.nodes), arch.nodes)}{i.fix && <span className="mt-0.5 block text-emerald-700">Fix: {i.fix}</span>}</div>)}
      </Block>
      <div className="mx-4 border-t border-slate-200" />
      <Block title="Behavior">
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3"><span className="inline-flex items-center text-xs text-slate-600">Call type<Help topic="callType" /></span>
            <Segmented<EdgeMode> size="xs" value={e.mode} onChange={(v) => set((x) => { x.mode = v; })} options={[{ value: "sync", label: "Direct" }, { value: "async", label: "Queued" }]} />
          </div>
          <div className="flex items-center justify-between gap-3"><span className="text-xs text-slate-600">Carries</span>
            <Segmented<Traffic> size="xs" value={traffic} onChange={(v) => set((x) => { x.traffic = v; })} options={[{ value: "both", label: "All" }, { value: "read", label: "Reads" }, { value: "write", label: "Writes" }]} />
          </div>
          <div className="flex items-center justify-between gap-3"><span className="inline-flex items-center text-xs text-slate-600">Calls per request<Help topic="callsPerRequest" /></span>
            <NumInput label="Calls per request" value={ratio} min={0} max={1000} step={0.1} onChange={(v) => v !== undefined && set((x) => { x.ratio = v; })} className="w-20" />
          </div>
          <Muted>A queued connection out of a queue is drawn dashed, and its load waits there. One into a queue is drawn as a direct call, because the caller waits until the queue has taken the message.</Muted>
        </div>
      </Block>
      {profile !== "standard" && (
        <Block className="!py-1">
          <Disclosure label="Advanced">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Locality" help="locality">
                <Select<string>
                  value={e.locality ?? ""}
                  onChange={(v) => updateEdge(key, (x) => { if (v) x.locality = v as ArchEdge["locality"]; else delete x.locality; })}
                  options={[{ value: "", label: profile === "production" ? "Spread over two zones (default)" : "Same zone (default)" }, { value: "same_az", label: "Same zone" }, { value: "cross_az", label: "Across zones" }, { value: "internet", label: "Internet" }]}
                />
              </Field>
              <Field label="Retry rate" help="retryRate" hint="0 to 0.99">
                <NumInput value={e.retryRate} min={0} max={0.99} step={0.05} allowEmpty onChange={(v) => updateEdge(key, (x) => { if (v === undefined) delete x.retryRate; else x.retryRate = v; })} />
              </Field>
            </div>
          </Disclosure>
        </Block>
      )}
    </div>
  );
}

/** What one request does here: the capacity then follows from the CPU of the size, not from the chart's assumption. */
function WorkFields({ kind, work, row, onChange }: { kind: "cpu" | "database"; work: NodeConfig["work"]; row: string; onChange: (w: NodeConfig["work"]) => void }) {
  const set = (k: "reads" | "writes" | "cpuMs", v: number | undefined) => {
    const next = { ...work, [k]: v || undefined };
    onChange(next.reads || next.writes || next.cpuMs ? next : undefined);
  };
  const ms = workCpuMs(kind, work), cpus = vcpusOf(row);
  return (
    <fieldset className="mb-3">
      <legend className="mb-1 text-xs font-medium text-slate-600">What one request does here</legend>
      <div className={`grid gap-2 ${kind === "database" ? "grid-cols-3" : ""}`}>
        {kind === "database" && <>
          <label className="flex flex-col items-start gap-1 text-xs text-slate-600">Indexed reads<NumInput label="Indexed reads" value={work?.reads} min={0} allowEmpty placeholder="0" onChange={(v) => set("reads", v)} /></label>
          <label className="flex flex-col items-start gap-1 text-xs text-slate-600">Writes<NumInput label="Writes" value={work?.writes} min={0} allowEmpty placeholder="0" onChange={(v) => set("writes", v)} /></label>
        </>}
        <label className="flex flex-col items-start gap-1 text-xs text-slate-600">{kind === "database" ? "Other CPU, ms" : "CPU time, ms"}<NumInput label="CPU milliseconds" value={work?.cpuMs} min={0} allowEmpty placeholder="0" onChange={(v) => set("cpuMs", v)} /></label>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-600">{ms > 0 && cpus ? <>{Number(ms.toPrecision(3))} ms of CPU for each request, so one replica serves {Math.floor(cpuCapacity(cpus, ms)).toLocaleString()} requests per second at 100% CPU.</> : kind === "database" ? "Empty: the price chart's capacity. Slow queries go in CPU time; pg_stat_statements shows theirs." : "Empty: the price chart's capacity. A profiler or a load test gives this figure."}</p>
    </fieldset>
  );
}
