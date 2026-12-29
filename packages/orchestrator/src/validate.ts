// Request validation for the public API. Every POST body is checked here before any engine or LLM work starts:
// shape, enum values, list lengths, string lengths and nesting depth. Messages are safe to send back to the client.
import type { Architecture, ScenarioRequest, ScenarioStep } from "@systemcraft/shared";
import { getType, newerFormat } from "@systemcraft/knowledge";

export const LIMITS = {
  nodes: 200,
  edges: 400,
  /** JSON nesting depth of a whole request body */
  depth: 24,
  /** values of any kind in a whole request body */
  values: 100_000,
  stepsPerScenario: 25,
  reportOptions: 4,
  constraints: 20,
  idChars: 64,
  labelChars: 200,
  mutationIdChars: 200,
  questionChars: 2000,
  requirementChars: 2000,
  proseChars: 20_000,
} as const;

export class Invalid extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown, max: number) => typeof x === "string" && x.length > 0 && x.length <= max;

/** Nesting depth and size of a parsed JSON value, without recursion. */
export function checkShape(body: unknown): void {
  const stack: [unknown, number][] = [[body, 0]];
  let count = 0;
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (++count > LIMITS.values) throw new Invalid("The request is too large.", 413);
    if (v === null || typeof v !== "object") continue;
    if (d >= LIMITS.depth) throw new Invalid(`The request is nested too deeply (more than ${LIMITS.depth} levels).`);
    for (const x of Array.isArray(v) ? v : Object.values(v)) stack.push([x, d + 1]);
  }
}

/** An optional setting that must be one of a list. */
function oneOf(x: unknown, allowed: readonly string[], name: string): void {
  if (x !== undefined && x !== null && !allowed.includes(x as string)) throw new Invalid(`${name} must be one of ${allowed.join(", ")}`);
}

export function checkArchitecture(a: unknown, field = "architecture"): Architecture {
  if (!isObj(a)) throw new Invalid(`${field} is required`);
  const newer = newerFormat(a);
  if (newer) throw new Invalid(newer);
  if (!Array.isArray(a.nodes) || !Array.isArray(a.edges)) throw new Invalid(`${field}.nodes and ${field}.edges must be lists`);
  if (!isObj(a.workload)) throw new Invalid(`${field}.workload is required`);
  if (!isObj(a.constraints)) throw new Invalid(`${field}.constraints is required`);
  if (a.nodes.length > LIMITS.nodes) throw new Invalid(`A design can have at most ${LIMITS.nodes} components.`, 413);
  if (a.edges.length > LIMITS.edges) throw new Invalid(`A design can have at most ${LIMITS.edges} connections.`, 413);
  if (a.name !== undefined && a.name !== null && typeof a.name !== "string") throw new Invalid(`${field}.name must be text`);
  oneOf(a.profile, ["standard", "advanced", "production"], `${field}.profile`);
  a.nodes.forEach((n, i) => {
    if (!isObj(n)) throw new Invalid(`component ${i + 1} must be an object`);
    if (!str(n.id, LIMITS.idChars)) throw new Invalid(`component ${i + 1} needs an id of 1 to ${LIMITS.idChars} characters`);
    if (!str(n.type, LIMITS.idChars)) throw new Invalid(`component ${i + 1} needs a type`);
    if (n.label !== undefined && n.label !== null && (typeof n.label !== "string" || n.label.length > LIMITS.labelChars)) throw new Invalid(`component ${i + 1}'s label must be text of at most ${LIMITS.labelChars} characters`);
    if (n.tier !== undefined && !isObj(n.tier)) throw new Invalid(`component ${i + 1}'s tier must be an object`);
    const size = (n.tier as Record<string, unknown> | undefined)?.instanceSize;
    if (size !== undefined && size !== null && (typeof size !== "string" || size.length > LIMITS.idChars)) throw new Invalid(`component ${i + 1}'s instanceSize must be text`);
    // without one it gets the type's usual size, as in the browser
    if (typeof size !== "string") n.tier = { replicas: 1, ...(n.tier as object | undefined), instanceSize: getType(n.type as string)?.defaultTier ?? "" };
    if (n.config !== undefined && !isObj(n.config)) throw new Invalid(`component ${i + 1}'s config must be an object`);
    oneOf(n.commitment, ["on_demand", "ri_1y", "sp_3y", "spot"], `component ${i + 1}'s commitment`);
  });
  a.edges.forEach((e, i) => {
    if (!isObj(e)) throw new Invalid(`connection ${i + 1} must be an object`);
    if (!str(e.from, LIMITS.idChars) || !str(e.to, LIMITS.idChars)) throw new Invalid(`connection ${i + 1} needs 'from' and 'to'`);
    oneOf(e.locality, ["same_az", "cross_az", "internet"], `connection ${i + 1}'s locality`);
  });
  return a as unknown as Architecture;
}

const SIZINGS = ["none", "repair", "optimise"] as const;
const DIRECTIONS = ["vertical", "horizontal", "cheapest"] as const;
const BILLING = ["during_peak", "always"] as const;

export function checkSizing(x: unknown): ScenarioRequest["sizing"] {
  if (x === undefined || x === null) return "none";
  if (typeof x !== "string" || !(SIZINGS as readonly string[]).includes(x)) throw new Invalid(`sizing must be one of ${SIZINGS.join(", ")}`);
  return x as ScenarioRequest["sizing"];
}

export function checkSteps(x: unknown): ScenarioStep[] {
  if (!Array.isArray(x)) throw new Invalid("steps must be a list");
  if (x.length > LIMITS.stepsPerScenario) throw new Invalid(`A scenario can have at most ${LIMITS.stepsPerScenario} steps.`, 413);
  return x.map((s, i): ScenarioStep => {
    if (!isObj(s)) throw new Invalid(`step ${i + 1} must be an object`);
    switch (s.kind) {
      case "surge":
        if (typeof s.level !== "number" || !Number.isFinite(s.level) || s.level < 1 || s.level > 1000) throw new Invalid(`step ${i + 1}: surge level must be a number from 1 to 1000`);
        return { kind: "surge", level: s.level };
      case "mutation":
        if (!str(s.id, LIMITS.mutationIdChars)) throw new Invalid(`step ${i + 1}: mutation needs an id`);
        return { kind: "mutation", id: s.id as string };
      case "scale":
        if (!str(s.node, LIMITS.idChars)) throw new Invalid(`step ${i + 1}: scale needs a node`);
        if (typeof s.direction !== "string" || !(DIRECTIONS as readonly string[]).includes(s.direction)) throw new Invalid(`step ${i + 1}: direction must be one of ${DIRECTIONS.join(", ")}`);
        return { kind: "scale", node: s.node as string, direction: s.direction as "vertical" };
      case "billing":
        if (typeof s.mode !== "string" || !(BILLING as readonly string[]).includes(s.mode)) throw new Invalid(`step ${i + 1}: billing mode must be one of ${BILLING.join(", ")}`);
        return { kind: "billing", mode: s.mode as "always" };
      case "transfer":
        if (typeof s.on !== "boolean") throw new Invalid(`step ${i + 1}: transfer needs on: true or false`);
        return { kind: "transfer", on: s.on };
      default:
        throw new Invalid(`step ${i + 1}: kind must be surge, mutation, scale, billing or transfer`);
    }
  });
}

export function checkScenario(x: unknown, i?: number): ScenarioRequest {
  const where = i === undefined ? "scenario" : `option ${i + 1}`;
  if (!isObj(x)) throw new Invalid(`${where} must be an object`);
  if (x.label !== undefined && (typeof x.label !== "string" || x.label.length > LIMITS.labelChars)) throw new Invalid(`${where}: label must be text of at most ${LIMITS.labelChars} characters`);
  return { label: typeof x.label === "string" && x.label ? x.label : i === undefined ? "Scenario" : `Option ${i + 1}`, steps: checkSteps(x.steps), sizing: checkSizing(x.sizing) };
}

export function checkOptions(x: unknown): ScenarioRequest[] {
  if (!Array.isArray(x)) throw new Invalid("options must be a list");
  if (x.length < 2) throw new Invalid("a report needs at least two options");
  if (x.length > LIMITS.reportOptions) throw new Invalid(`a report compares at most ${LIMITS.reportOptions} options`);
  return x.map((o, i) => checkScenario(o, i));
}

export function checkText(x: unknown, field: string, max: number, required = true): string {
  if (x === undefined || x === null) { if (required) throw new Invalid(`${field} is required`); return ""; }
  if (typeof x !== "string") throw new Invalid(`${field} must be text`);
  if (required && !x.trim()) throw new Invalid(`${field} is required`);
  if (x.length > max) throw new Invalid(`${field} can be at most ${max} characters`, 413);
  return x;
}

export function checkConstraints(x: unknown): { kind: string; node: string }[] {
  if (x === undefined || x === null) return [];
  if (!Array.isArray(x)) throw new Invalid("constraints must be a list");
  if (x.length > LIMITS.constraints) throw new Invalid(`at most ${LIMITS.constraints} constraints`);
  return x.map((c, i) => {
    if (!isObj(c) || !str(c.kind, LIMITS.idChars) || !str(c.node, LIMITS.idChars)) throw new Invalid(`constraint ${i + 1} needs a kind and a node`);
    return { kind: c.kind as string, node: c.node as string };
  });
}

/** Rules read from a requirement that the person turned down, as "kind:node". */
export function checkRuleKeys(x: unknown): string[] | undefined {
  if (x === undefined || x === null) return undefined;
  if (!Array.isArray(x) || x.length > LIMITS.constraints || !x.every((k) => str(k, LIMITS.idChars * 2))) throw new Invalid(`skipRules must be a list of at most ${LIMITS.constraints} rules`);
  return x as string[];
}

export function checkAssumptions(x: unknown): { cacheHitRatio?: boolean; completionWindow?: boolean } | undefined {
  if (x === undefined || x === null) return undefined;
  if (!isObj(x)) throw new Invalid("assumptions must be an object");
  const out: { cacheHitRatio?: boolean; completionWindow?: boolean } = {};
  for (const k of ["cacheHitRatio", "completionWindow"] as const) {
    if (x[k] === undefined) continue;
    if (typeof x[k] !== "boolean") throw new Invalid(`assumptions.${k} must be true or false`);
    out[k] = x[k] as boolean;
  }
  return out;
}

/** ?limit=: a whole number from 1 to 200, 50 when missing or not a number. */
export function checkLimit(x: unknown): number {
  const n = typeof x === "string" && /^\d{1,6}$/.test(x) ? Number(x) : NaN;
  return Number.isFinite(n) ? Math.max(1, Math.min(200, n)) : 50;
}
