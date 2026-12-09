import { defineConfig } from "vitest/config";

// Run with `pnpm --filter @secretlobby/email test`.
export default defineConfig({
  test: {
    name: "@secretlobby/email",
    environment: "node",
    include: ["src/**/*.{test,spec}.ts"],
  },
});
