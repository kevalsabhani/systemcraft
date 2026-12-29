// The registry is data, and the engine's logic must not branch on a component type's name (registry.ts header): a
// new type that reuses a trait then needs no engine code. This scans the engine's source for any registry type id
// written as a string literal.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REGISTRY } from "@systemcraft/knowledge";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
/** Files that hold designs as data, not logic: sample designs and the draft templates name types the way a user's
 *  design file does. */
const DATA_FILES: Record<string, string> = {
  "samples.ts": "sample designs (data, like a user's design file)",
  "examples.ts": "the examples people open (data)",
  "draft.ts": "draft templates and the requirement-to-type vocabulary (data)",
};

describe("engine logic names no component type", () => {
  const ids = REGISTRY.map((t) => t.id);
  const files = readdirSync(src).filter((f) => f.endsWith(".ts") && !(f in DATA_FILES));

  it("scans every logic file", () => {
    expect(files).toContain("engine.ts");
    expect(files).toContain("sizer.ts");
    expect(files).toContain("formulas.ts");
  });

  for (const f of files) {
    it(`${f} has no type-id string literal`, () => {
      // a role comparison ("compute" is both a role and a type id) is not a type branch
      const text = readFileSync(resolve(src, f), "utf8").replace(/\brole\s*===?\s*["'`][a-z_]+["'`]/g, "");
      const hits = ids.filter((id) => new RegExp(`["'\`]${id}["'\`]`).test(text));
      expect(hits).toEqual([]);
    });
  }
});
