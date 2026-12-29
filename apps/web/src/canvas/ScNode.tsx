import { memo } from "react";
import { Handle, Position, BaseEdge, EdgeLabelRenderer, getBezierPath, type Node, type NodeProps, type Edge, type EdgeProps } from "@xyflow/react";
import type { ArchEdge, ArchNode, EdgeResult, NodeResult } from "@systemcraft/shared";
import { getType } from "@systemcraft/knowledge";
import { resolveTier } from "@systemcraft/engine";
import { fmt, fmtPv, healthStyle } from "../format";
import { Num } from "../components/Num";
import { RoleIcon } from "../components/Icon";
import { tierLabel } from "../format";

export type ScNodeData = {
  node: ArchNode;
  res?: NodeResult;
  critical: boolean;
  /** named by a failed check */
  limit: string | null;
  spof: boolean;
  /** on a scenario: this part is new, or was another size in the design */
  was?: string;
  /** as overloaded as the part that is named the worst */
  tied?: boolean;
  /** the design cannot be worked out because of this part */
  error?: boolean;
  /** show the cost with every copy on all month */
  kept?: boolean;
  /** in the right half of the design: its far label grows to the left */
  onRight?: boolean;
};
export type ScNodeType = Node<ScNodeData, "sc">;

/** The one-word state on the corner of a card. */
const Tag = ({ className, title, children }: { className: string; title?: string; children: string }) => <span className={`absolute -top-3 right-3 rounded-full px-1.5 py-px text-[10px] font-semibold ${className}`} title={title}>{children}</span>;

function ScNodeImpl({ data, selected }: NodeProps<ScNodeType>) {
  const { node: n, res } = data;
  const ct = getType(n.type);
  // a part no request reaches is not "healthy", it is not in use yet
  const idle = !!res && res.totalRps.value === 0;
  const hs = healthStyle(idle ? "elastic" : res?.health);
  const u = res?.utilisation?.value ?? null;
  const tier = tierLabel(res?.tierId ?? resolveTier(n.tier.instanceSize));
  const size = tier.split(/ · |: /)[0].replace(/ \(.*\)$/, "").replace(/^(Small|Medium|Large)$/, "$1 instance");
  const replicas = res?.replicas ?? n.tier.replicas;
  const isBuffer = (res?.trait ?? ct?.trait) === "buffer";
  const offPath = res && res.latency.state === "NOT_APPLICABLE";
  return (
    <div
      className={`relative w-[206px] rounded-2xl border bg-white text-left shadow-[0_2px_10px_-4px_rgba(15,23,42,0.18)] hover:border-slate-400 ${selected ? "border-indigo-500 ring-4 ring-indigo-500/15" : data.limit || data.error ? "border-rose-400" : data.was ? "border-violet-400 ring-4 ring-violet-400/20" : "border-slate-200"}`}
      title={`${ct?.label ?? n.type} · id ${n.id}${data.spof ? " · single point of failure" : ""}`}
    >
      {/* only the health stripe is clipped to the rounded corners: clipping the card would cut the connection dots in half */}
      <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl" aria-hidden>
        <span className="absolute inset-y-0 left-0 w-1" style={{ background: res ? hs.hex : "#e2e8f0" }} />
      </span>
      <Handle type="target" position={Position.Left} className="!h-2.5 !w-2.5 !border-2 !border-white !bg-slate-400" />
      <div className="flex items-center gap-2 py-2 pl-3.5 pr-2.5">
        <RoleIcon role={ct?.role ?? ""} size={30} />
        <div className="min-w-0 flex-1">
          <div className="line-clamp-2 break-words text-[13px] font-semibold leading-4 text-slate-900" title={n.label || n.id}>{n.label || n.id}</div>
          <div className="flex text-[11px] leading-4 text-slate-600" title={`${tier} × ${replicas}${!data.kept && res?.normalReplicas?.value != null && res.normalReplicas.value < replicas ? `; ${res.normalReplicas.value} between peaks, so the others cost less` : ""}`}><span className="truncate">{size}</span>{replicas > 1 && <span className="shrink-0 whitespace-pre font-medium text-slate-700">, {replicas} {!data.kept && (res?.normalReplicas?.value ?? replicas) < replicas ? "replicas at peak" : "replicas"}{ct?.replica ? ` (${replicas - 1} read-only)` : ""}</span>}</div>
        </div>
      </div>
      <div className="space-y-1.5 pb-2.5 pl-3.5 pr-2.5">
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-900/[0.07]">
            {u !== null && <div className="h-full rounded-full" style={{ width: `${Math.min(100, u)}%`, background: hs.hex }} />}
          </div>
          <span className="w-14 text-right text-[11px] font-medium tabular-nums text-slate-700" title="Utilization at peak">
            {res?.utilisation ? <Num pv={res.utilisation} format="short" /> : <span className="text-slate-600">{res ? "no limit" : ""}</span>}
          </span>
        </div>
        <div className="flex justify-between text-[11px] tabular-nums text-slate-600">
          {data.kept && res ? <span title="Cost a month, with every replica on all month">{fmt(res.costAlways, "usd_per_month", "short")}</span> : <span title="Cost a month"><Num pv={res?.monthlyCost} format="short" /></span>}
          <span title="Latency of this component">{offPath ? (res.totalRps.value === 0 ? "no traffic yet" : "in the background") : (u ?? 0) >= 100 && res?.health === "critical" && res.latency.value !== null ? "backlog grows" : <>{res?.latency.value != null && ""}<Num pv={res?.latency} format="short" /></>}</span>
        </div>
        {isBuffer && res && (res.backlog?.value ?? 0) > 0 && (
          <div className="flex justify-between text-[11px] tabular-nums text-slate-600">
            <span>backlog <Num pv={res.backlog} /></span>
            <span>lag <Num pv={res.lag} /></span>
          </div>
        )}
      </div>
      {data.error ? <Tag className="bg-rose-600 text-white" title="The design cannot be calculated until this component is fixed">Needs fixing</Tag>
        : data.limit ? <Tag className="bg-rose-600 text-white">{data.limit}</Tag>
        : res?.health === "critical" ? <Tag className="bg-rose-100 text-rose-700 ring-1 ring-rose-200" title="Also over its limit">Over capacity</Tag>
        : res?.health === "warning" ? <Tag className="bg-amber-100 text-amber-800 ring-1 ring-amber-200" title="Close to its limit">Near capacity</Tag>
        : res?.health === "saturated_draining" ? <Tag className="bg-blue-100 text-blue-800 ring-1 ring-blue-200" title="A backlog builds up at the peak and clears in time afterwards">Catching up</Tag> : null}
      {(data.limit || data.error || data.tied) && <span className={`sc-far ${data.onRight ? "sc-far-right" : ""} ${data.limit || data.error ? "" : "sc-far-below" /* clear of the label of the part it is level with */}`} aria-hidden>{n.label || n.id}{u !== null && !data.error ? ` ${fmtPv(res!.utilisation!, "short")}` : ""}</span>}
      {data.was && <span className="absolute -top-3 left-3 max-w-[186px] truncate rounded-full bg-violet-600 px-1.5 py-px text-[10px] font-semibold text-white" title={data.was}>{data.was}</span>}
      <span className="sc-far-name" aria-hidden><span className="line-clamp-2 break-words">{n.label || n.id}</span></span>
      <Handle type="source" position={Position.Right} className="!h-2.5 !w-2.5 !border-2 !border-white !bg-indigo-500" />
    </div>
  );
}

export const ScNode = memo(ScNodeImpl);

export type ScEdgeData = { edge: ArchEdge; res?: EdgeResult; critical: boolean; later: boolean; /** how far to move the figure down, clear of a card */ below?: number };
export type ScEdgeType = Edge<ScEdgeData, "sc">;

function ScEdgeImpl(props: EdgeProps<ScEdgeType>) {
  const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, selected, data } = props;
  const [path, lx, ly] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  // only work that leaves a queue happens later; a call into one is an ordinary call, whatever mode it was drawn with
  const async = !!data?.later;
  const stroke = selected ? "#6366f1" : data?.critical ? "#7c3aed" : async ? "#0891b2" : "#94a3b8";
  const traffic = data?.res?.traffic ?? data?.edge.traffic ?? "both";
  const ratio = data?.res?.ratio ?? data?.edge.ratio ?? 1;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={{ stroke, strokeWidth: selected ? 2.5 : data?.critical ? 2.5 : 1.5, strokeDasharray: async ? "6 4" : undefined }} />
      <EdgeLabelRenderer>
        <div
          className="nodrag nopan absolute rounded-full bg-[#f3f5f9] px-1.5 py-px text-[11px] font-medium tabular-nums text-slate-600"
          style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly + (data?.below ?? -12)}px)`, pointerEvents: "all", zIndex: 1001 /* above the edges of a selected part, which React Flow raises to 1000 */ }}
          title={`Requests a second at peak: ${traffic === "both" ? "reads and writes" : traffic + "s only"}${ratio !== 1 ? `, ratio ${ratio}` : ""}${async ? ", async" : ""}`}
        >
          <Num pv={data?.res?.rps} format="short" />{traffic !== "both" && <span className="font-normal text-slate-600"> {traffic}s</span>}
          {data?.res?.backEdge && <span className="ml-1 text-amber-700">cycle</span>}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

export const ScEdge = memo(ScEdgeImpl);
