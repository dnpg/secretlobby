// =============================================================================
// Baseline security headers shared by every route in this app. Route modules
// (starting with app/root.tsx) call `securityHeaders()` from their exported
// `headers()` function so React Router merges these onto every response.
//
// Deliberately does NOT set a script-src CSP: the app relies on inline
// `<script>` tags (color-mode bootstrap, GTM/GA snippets) and third-party
// tag-manager scripts, which a script-src policy would break. Only
// `frame-ancestors` is set, to stop this app's pages from being framed by an
// untrusted origin.
// =============================================================================

export function securityHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "frame-ancestors 'none'",
  };

  if (process.env.NODE_ENV === "production") {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }

  return headers;
}
