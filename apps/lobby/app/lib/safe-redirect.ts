// Kept in sync with apps/console/app/lib/safe-redirect.ts.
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
 *   - ASCII control characters (tab, CR, LF, NUL, DEL…), raw or
 *     percent-encoded. Browsers strip tab/newline from URLs, so
 *     `/\t/evil.example` becomes `//evil.example`.
 *   - anything not starting with `/`
 *
 * As a final belt-and-braces check the value is resolved against a dummy
 * origin and must stay on that origin.
 */
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const CHECK_ORIGIN = "http://safe-redirect.invalid";

function isUnsafe(value: string): boolean {
  if (CONTROL_CHARS.test(value)) return true;
  if (value.includes("\\")) return true;
  if (!value.startsWith("/")) return true;
  if (value.startsWith("//")) return true;
  return false;
}

export function safeRedirect(
  to: FormDataEntryValue | string | null | undefined,
  fallback = "/",
): string {
  if (typeof to !== "string") return fallback;

  const value = to.trim();
  if (isUnsafe(value)) return fallback;

  // Check the decoded form too: `/%09/evil.example`, `/%5Cevil.example`,
  // `/%2F/evil.example` are harmless as long as nothing downstream decodes
  // them, but there's no legitimate reason for a redirect target to need
  // them, so refuse rather than reason about every consumer.
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return fallback;
  }
  if (isUnsafe(decoded)) return fallback;

  try {
    const url = new URL(value, CHECK_ORIGIN);
    if (url.origin !== CHECK_ORIGIN) return fallback;
  } catch {
    return fallback;
  }

  return value;
}
