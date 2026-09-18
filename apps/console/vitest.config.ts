import { defineConfig } from "vitest/config";
import path from "path";

// Modelled on packages/auth/vitest.config.ts. NOT part of the (currently
// broken) root vitest.config.ts / vitest.workspace.ts — run directly with
// `pnpm --filter @secretlobby/console test` or
// `cd apps/console && npx vitest run`.
export default defineConfig({
  test: {
    name: "@secretlobby/console",
    globals: true,
    environment: "node",
    include: ["app/**/*.{test,spec}.{js,ts,tsx}"],
  },
  resolve: {
    alias: [
      // Matches the "~/*" -> "./app/*" path mapping in tsconfig.json.
      { find: "~", replacement: path.resolve(__dirname, "./app") },
      // Mutation/model modules import `prisma` from here; tests mock this
      // module wholesale with `vi.mock("@secretlobby/db", ...)`, but Vite
      // still needs to resolve the specifier to know what it's mocking.
      { find: "@secretlobby/db", replacement: path.resolve(__dirname, "../../packages/db/src") },
    ],
  },
});
