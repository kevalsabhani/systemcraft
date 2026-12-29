// Bundles the orchestrator plus the workspace sources (engine, knowledge, shared) into dist/server.js, and beside it
// its worker threads (dist/worker.js) and the operator's command (dist/admin.js).
// Third-party packages stay external and load from node_modules at runtime.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const isWorkspace = (p) => p.startsWith("@systemcraft/") || p.startsWith(".") || p.startsWith("/");

await build({
  entryPoints: { server: resolve(root, "packages/orchestrator/src/main.ts"), worker: resolve(root, "packages/orchestrator/src/worker.ts"), admin: resolve(root, "packages/orchestrator/src/admin.ts") },
  outdir: resolve(root, "dist"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  plugins: [{
    name: "externalize-node-modules",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => (args.kind === "entry-point" || isWorkspace(args.path) ? undefined : { path: args.path, external: true }));
    },
  }],
  logLevel: "info",
});
