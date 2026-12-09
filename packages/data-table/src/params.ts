/**
 * Loader-side parsing for the URL params the DataTable writes.
 *
 * These values come straight from the query string, so they are untrusted:
 * `parseInt(raw) || fallback` lets a negative through, which reaches Prisma as
 * a negative `skip` and throws a 500. Every loader that paginates should use
 * these helpers instead.
 */

export function parsePositiveInt(
  raw: string | null,
  fallback: number,
  max?: number,
): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return max ? Math.min(parsed, max) : parsed;
}

/**
 * Splits a comma-separated faceted-filter param and keeps only the values that
 * are actually part of the allowed set, so an unchecked cast can never hand
 * Prisma an invalid enum member.
 */
export function parseEnumList<T extends string>(
  raw: string | null,
  allowed: readonly T[],
): T[] {
  if (!raw) return [];
  const allowedSet = new Set<string>(allowed);
  return raw
    .split(",")
    .map((v) => v.trim())
    .filter((v): v is T => allowedSet.has(v));
}
