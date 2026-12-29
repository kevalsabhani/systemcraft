import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const API_TARGET = process.env.SYSTEMCRAFT_API ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // vendor code changes rarely, so it is split from the app and cached across deploys
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/scheduler")) return "react";
          if (id.includes("node_modules/@xyflow") || id.includes("node_modules/d3-")) return "flow";
          if (id.includes("node_modules/decimal.js")) return "decimal";
          if (id.includes("node_modules/html-to-image")) return "html-to-image";
          if (id.includes("packages/engine") || id.includes("packages/knowledge") || id.includes("packages/shared")) return "engine";
          return undefined;
        },
      },
    },
  },
  server: { port: 5173, proxy: { "/api": { target: API_TARGET, changeOrigin: true }, "/auth": { target: API_TARGET, changeOrigin: true } } },
  preview: { port: 4173, proxy: { "/api": { target: API_TARGET, changeOrigin: true } } },
});
