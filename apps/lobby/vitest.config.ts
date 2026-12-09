import { defineConfig } from "vitest/config";
import path from "path";

// Modelled on apps/console/vitest.config.ts. Run with
// `pnpm --filter @secretlobby/lobby test`.
export default defineConfig({
  test: {
    name: "@secretlobby/lobby",
    environment: "node",
    include: ["app/**/*.{test,spec}.{js,ts,tsx}"],
  },
  resolve: {
    alias: [
      { find: "~", replacement: path.resolve(__dirname, "./app") },
      { find: "@secretlobby/db", replacement: path.resolve(__dirname, "../../packages/db/src") },
    ],
  },
});
