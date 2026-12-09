import type { Config } from "@react-router/dev/config";

export default {
  ssr: true,
  future: {
    // Enables route `middleware` exports. `_layout` uses a server middleware
    // to enforce the staff session for every child route on both document
    // and single-fetch data requests (see app/lib/auth.server.ts).
    v8_middleware: true,
  },
} satisfies Config;
