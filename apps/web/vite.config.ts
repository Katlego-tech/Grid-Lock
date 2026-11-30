import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  // Requests go to the same origin under /api; in development Vite forwards them to the API.
  const apiTarget = env.VITE_API_TARGET ?? process.env.VITE_API_TARGET ?? "http://localhost:8000";

  return {
    plugins: [react(), tailwindcss()],
    server: {
      // tokens.css is served from docs/design/assets, outside this package.
      fs: { allow: [repoRoot] },
      proxy: { "/api": { target: apiTarget, changeOrigin: true } },
    },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test-setup.ts"],
    },
  };
});
