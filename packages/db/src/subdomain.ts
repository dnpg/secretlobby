import { prisma } from "./client.js";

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
