// Every JSON schema sent to the model (strict tool inputs and structured replies) must follow the API's rules for
// strict schemas; a schema that breaks one is refused with a 400 before the model runs, so the AI silently falls
// back to template answers. This was found live: an enum on type ["string", "null"] was refused.
import { describe, it, expect } from "vitest";
import { advisorTools, LLM_SCHEMAS } from "../src/ai";

const UNSUPPORTED = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength"];

function problems(schema: unknown, path: string, out: string[]): string[] {
  if (!schema || typeof schema !== "object") return out;
  const s = schema as Record<string, unknown>;
  if (s.enum && Array.isArray(s.type)) out.push(`${path}: enum on a type list ${JSON.stringify(s.type)} (use anyOf)`);
  if (s.enum && typeof s.type === "string") {
    for (const v of s.enum as unknown[]) if (v !== null && typeof v !== (s.type === "integer" ? "number" : s.type)) out.push(`${path}: enum value ${JSON.stringify(v)} is not a ${s.type}`);
  }
  const isObject = s.type === "object" || (Array.isArray(s.type) && s.type.includes("object"));
  if (isObject) {
    if (s.additionalProperties !== false) out.push(`${path}: object without additionalProperties: false`);
    const props = Object.keys((s.properties as object) ?? {});
    const req = (s.required as string[]) ?? [];
    for (const p of props) if (!req.includes(p)) out.push(`${path}: property '${p}' is not required`);
  }
  for (const k of UNSUPPORTED) if (k in s) out.push(`${path}: unsupported keyword ${k}`);
  for (const [k, v] of Object.entries(s.properties ?? {})) problems(v, `${path}.${k}`, out);
  if (s.items) problems(s.items, `${path}[]`, out);
  for (const k of ["anyOf", "allOf"] as const) (s[k] as unknown[] | undefined)?.forEach((v, i) => problems(v, `${path}.${k}[${i}]`, out));
  return out;
}

describe("schemas sent to the model follow the strict-schema rules", () => {
  const tools = advisorTools(null as never, null as never, { calls: 0 });
  for (const t of tools) it(`tool ${t.name}`, () => expect(problems(t.input_schema, t.name, [])).toEqual([]));
  for (const [name, schema] of Object.entries(LLM_SCHEMAS)) it(`reply ${name}`, () => expect(problems(schema, name, [])).toEqual([]));

  it("the checker catches the enum-on-a-type-list mistake", () => {
    expect(problems({ type: ["string", "null"], enum: ["a", null] }, "x", [])).toHaveLength(1);
  });
});
