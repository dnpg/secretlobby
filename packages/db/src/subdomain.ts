import { prisma } from "./client.js";
import type { Prisma } from "./generated/client/client.js";

/**
 * Hosts that must never be claimed as a lobby or account subdomain: app hosts,
 * infrastructure names, and the CNAME target custom domains point at.
 */
export const RESERVED_SUBDOMAINS = new Set([
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "billing",
  "blog",
  "cdn",
  "console",
  "dashboard",
  "dev",
  "docs",
  "ftp",
  "help",
  "lobby",
  "login",
  "mail",
  "media",
  "preview",
  "signup",
  "smtp",
  "staging",
  "static",
  "status",
  "super-admin",
  "support",
  "test",
  "webhooks",
  "www",
]);

export const SUBDOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

export type SubdomainCheck =
  | { ok: true }
  | { ok: false; error: string };

/**
 * `Lobby.slug` and `Account.slug` are both served as `{slug}.{CORE_DOMAIN}`, so
 * they share one namespace: a check against only one of the two tables lets a
 * tenant shadow another tenant's host. Every place that assigns a slug should
 * go through here.
 */
export async function checkSubdomainAvailable(
  slug: string,
  exclude: { lobbyId?: string; accountId?: string } = {},
): Promise<SubdomainCheck> {
  if (!slug || slug.length < 2) {
    return { ok: false, error: "Handle must be at least 2 characters" };
  }

  if (!SUBDOMAIN_RE.test(slug)) {
    return {
      ok: false,
      error: "Handle can only contain lowercase letters, numbers, and hyphens",
    };
  }

  if (RESERVED_SUBDOMAINS.has(slug)) {
    return { ok: false, error: "This handle is reserved" };
  }

  const [lobby, account] = await Promise.all([
    prisma.lobby.findUnique({ where: { slug }, select: { id: true } }),
    prisma.account.findUnique({ where: { slug }, select: { id: true } }),
  ]);

  if (lobby && lobby.id !== exclude.lobbyId) {
    return { ok: false, error: "This handle is already taken" };
  }

  if (account && account.id !== exclude.accountId) {
    return { ok: false, error: "This handle is already taken" };
  }

  return { ok: true };
}

/** DNS labels top out at 63 characters; keep room for a "-NNN" suffix. */
const MAX_BASE_LENGTH = 50;

/**
 * Turn free text (an account name, a Google display name) into a subdomain
 * candidate that satisfies SUBDOMAIN_RE. Does NOT check availability or the
 * reserved list — pair it with `findAvailableSubdomain`.
 */
export function slugifyHandle(input: string): string {
  let slug = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents: "Café" -> "Cafe"
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!slug) slug = "account";
  // Historical convention (pre-dates this helper): handles start with a letter.
  if (!/^[a-z]/.test(slug)) slug = `account-${slug}`;
  if (slug.length < 2) slug = `account-${slug}`;

  return slug.slice(0, MAX_BASE_LENGTH).replace(/-+$/g, "");
}

/** Any client with read access to Lobby/Account — `prisma` or a transaction. */
type SubdomainReader = Pick<Prisma.TransactionClient, "lobby" | "account">;

/**
 * Pick a subdomain that is free across BOTH `Lobby.slug` and `Account.slug`
 * (they share the `{slug}.{CORE_DOMAIN}` namespace) and is not reserved.
 * Tries the bare slug first, then `{slug}-2`, `{slug}-3`, ... — the same
 * scheme the lobby_slug_is_subdomain migration uses to break ties.
 *
 * A new account and its default lobby both take the returned slug (the
 * migration convention: an account's first lobby is served at the bare account
 * slug), so the result must be free in both tables.
 *
 * Pass a transaction client so the read happens inside the same transaction
 * that inserts the rows. This narrows, but cannot close, the race with a
 * concurrent signup; callers must still treat a P2002 on insert as "retry".
 */
export async function findAvailableSubdomain(
  input: string,
  db: SubdomainReader = prisma,
): Promise<string> {
  const base = slugifyHandle(input);

  const [lobbies, accounts] = await Promise.all([
    db.lobby.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } }),
    db.account.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } }),
  ]);
  const taken = new Set<string>([
    ...lobbies.map((l) => l.slug),
    ...accounts.map((a) => a.slug),
  ]);

  const isFree = (slug: string) => !taken.has(slug) && !RESERVED_SUBDOMAINS.has(slug);

  if (isFree(base)) return base;
  for (let n = 2; n < 10_000; n++) {
    const candidate = `${base}-${n}`;
    if (isFree(candidate)) return candidate;
  }
  // Unreachable in practice; fall back to a random suffix rather than loop.
  return `${base}-${Math.random().toString(36).slice(2, 8)}`;
}
