// =============================================================================
// Baseline security headers shared by this app's routes. `app/root.tsx`
// exports a `headers()` that calls `securityHeaders()` so every route gets
// these by default; a route that needs a different policy (see
// `app/routes/api.designer-preview.tsx`) exports its own `headers()`, which
// React Router uses instead of the root's for that route.
//
// Deliberately does NOT set a script-src CSP: inline `<script>` tags
// (color-mode bootstrap) and tag-manager scripts would break under one.
// Only `frame-ancestors` is set.
// =============================================================================

// Mirrors the console-origin derivation in `app/lib/api-cors.server.ts` (kept
// as a private copy here rather than importing, so this module — used by
// every route via root.tsx — has no dependency on the audio-API CORS
// helper's internals). See that file for the full rationale and env var
// priority order (CONSOLE_ORIGIN, then CONSOLE_URL, then a local-dev
// fallback).
function getConsoleOrigin(): string {
  const explicit = process.env.CONSOLE_ORIGIN;
  if (explicit && explicit.trim()) return explicit.trim().replace(/\/+$/, "");

  const consoleUrl = process.env.CONSOLE_URL;
  if (consoleUrl && consoleUrl.trim()) {
    let url = consoleUrl.trim();
    // CONSOLE_URL may be protocol-relative (e.g. `//console.secretlobby.co`).
    if (url.startsWith("//")) {
      url = (process.env.NODE_ENV === "production" ? "https:" : "http:") + url;
    }
    return url.replace(/\/+$/, "");
  }

  return "http://console.secretlobby.local";
}

// Same static allowlist `app/routes/api.designer-preview.tsx` sets on its
// own `frame-ancestors` directive — local dev hosts plus any
// `*.secretlobby.co` subdomain (where CONSOLE_ORIGIN/CONSOLE_URL normally
// resolve in every environment). Kept identical here so the site-wide
// default below stays consistent with that route's policy.
const STATIC_FRAME_ANCESTORS =
  "'self' http://*.secretlobby.local http://localhost:* http://127.0.0.1:* https://*.secretlobby.co";

/**
 * `frame-ancestors` value for this app's pages. Public lobby pages aren't
 * normally framed, but the console's page-builder canvas embeds lobby pages
 * (and `/api/designer-preview` specifically, which overrides this default
 * with its own `headers()`). We start from the same static allowlist the
 * designer-preview route uses, and additionally allow the *actual* derived
 * console origin explicitly — covering a CONSOLE_URL/CONSOLE_ORIGIN that
 * isn't a `*.secretlobby.co` or `*.secretlobby.local` host.
 */
export function frameAncestors(): string {
  const consoleOrigin = getConsoleOrigin();
  if (STATIC_FRAME_ANCESTORS.includes(consoleOrigin)) return STATIC_FRAME_ANCESTORS;
  return `${STATIC_FRAME_ANCESTORS} ${consoleOrigin}`;
}

export function securityHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": `frame-ancestors ${frameAncestors()}`,
    // X-Frame-Options is ignored when CSP frame-ancestors is present in
    // modern browsers (see api.designer-preview.tsx).
  };

  if (process.env.NODE_ENV === "production") {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }

  return headers;
}
