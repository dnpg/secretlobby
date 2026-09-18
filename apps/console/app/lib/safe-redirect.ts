/**
 * Validate a `redirectTo` value that came from a query string or a form field.
 *
 * These values are attacker-controllable — anyone can send a link with
 * `?redirectTo=...` — so they are only ever used when they are a path on this
 * origin. Anything else falls back to `fallback`.
 *
 * Rejected:
 *   - absolute URLs (`https://evil.example`) — classic open redirect
 *   - protocol-relative URLs (`//evil.example`), which browsers treat as
 *     absolute even though they start with a slash
 *   - backslashes, which some browsers normalise to `/` (`/\evil.example`)
 *   - anything not starting with `/`
 */
export function safeRedirect(
  to: FormDataEntryValue | string | null | undefined,
  fallback = "/",
): string {
  if (typeof to !== "string") return fallback;

  const value = to.trim();
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  if (value.includes("\\")) return fallback;

  return value;
}
