import { prisma, type Account, type Lobby } from "@secretlobby/db";
import { validatePreviewToken } from "@secretlobby/auth";

/** Cookie name for persisting preview token across navigation (e.g. after password submit) */
export const PREVIEW_COOKIE_NAME = "preview_token";

const PREVIEW_COOKIE_MAX_AGE = 60 * 60; // 1 hour, match token expiry

function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp("(^|;\\s*)" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$0") + "=([^;]*)"));
  return match ? decodeURIComponent(match[2].trim()) : null;
}

/**
 * Build Set-Cookie header value to persist preview token (call when URL has ?preview=token).
 */
export function getPreviewCookieHeader(token: string): string {
  const isProd = process.env.NODE_ENV === "production";
  return [
    `${PREVIEW_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    `Max-Age=${PREVIEW_COOKIE_MAX_AGE}`,
    "SameSite=Lax",
    ...(isProd ? ["Secure"] : []),
  ].join("; ");
}

/**
 * Build Set-Cookie header value to clear the preview cookie (exit preview).
 */
export function getClearPreviewCookieHeader(): string {
  const isProd = process.env.NODE_ENV === "production";
  return [
    `${PREVIEW_COOKIE_NAME}=`,
    "Path=/",
    "Max-Age=0",
    "SameSite=Lax",
    ...(isProd ? ["Secure"] : []),
  ].join("; ");
}

/**
 * Extract and validate preview token from the request (URL first, then cookie).
 * Cookie allows preview to persist across navigation (e.g. after password submit).
 * Returns the validated token info if valid, null otherwise.
 */
function getPreviewToken(request: Request): { lobbyId: string; accountId: string } | null {
  const url = new URL(request.url);
  const fromUrl = url.searchParams.get("preview");
  if (fromUrl) {
    const info = validatePreviewToken(fromUrl);
    if (info) return info;
  }
  const fromCookie = parseCookie(request.headers.get("Cookie"), PREVIEW_COOKIE_NAME);
  if (fromCookie) return validatePreviewToken(fromCookie);
  return null;
}

export function isLocalhost(request: Request): boolean {
  const url = new URL(request.url);
  const hostname = request.headers.get("host") || url.hostname;
  const hostWithoutPort = hostname.split(":")[0];
  return hostWithoutPort === "localhost" || hostWithoutPort === "127.0.0.1";
}

export interface TenantContext {
  account: Account | null;
  lobby: Lobby | null;
  subdomain: string | null;
  lobbySlug: string | null;
  isCustomDomain: boolean;
  isPreview: boolean;
}

/**
 * Account columns every tenant resolution path needs. Lobbies are selected with
 * `true` (all scalars) so the resolved value really is a `Lobby` — a partial
 * select silently drifts from `TenantContext`.
 */
const ACCOUNT_SELECT = {
  id: true,
  name: true,
  slug: true,
  subscriptionTier: true,
  stripeCustomerId: true,
  settings: true,
  defaultLobbyId: true,
  createdAt: true,
  updatedAt: true,
} as const;

/**
 * Get the actual hostname from the request.
 * Handles Traefik/proxy headers (X-Forwarded-Host) and direct host header.
 */
function getHostname(request: Request): string {
  const url = new URL(request.url);

  // Debug logging
  console.log("[subdomain] === Request Headers ===");
  console.log("[subdomain] X-Forwarded-Host:", request.headers.get("X-Forwarded-Host"));
  console.log("[subdomain] X-Forwarded-Proto:", request.headers.get("X-Forwarded-Proto"));
  console.log("[subdomain] X-Subdomain:", request.headers.get("X-Subdomain"));
  console.log("[subdomain] Host:", request.headers.get("host"));
  console.log("[subdomain] URL hostname:", url.hostname);
  console.log("[subdomain] Full URL:", request.url);
  console.log("[subdomain] CORE_DOMAIN env:", process.env.CORE_DOMAIN);

  // Check for proxy forwarded host (Traefik, nginx, etc.)
  const forwardedHost = request.headers.get("X-Forwarded-Host");
  if (forwardedHost) {
    console.log("[subdomain] Using X-Forwarded-Host:", forwardedHost);
    return forwardedHost.split(":")[0];
  }

  // Fall back to host header or URL hostname
  const hostname = request.headers.get("host") || url.hostname;
  console.log("[subdomain] Using fallback hostname:", hostname);
  return hostname.split(":")[0];
}

/**
 * Extract subdomain from the request hostname.
 * Handles Traefik (X-Forwarded-Host) and nginx (X-Subdomain) headers.
 */
export function extractSubdomain(request: Request): string | null {
  // First check for explicitly forwarded subdomain header (nginx)
  const forwardedSubdomain = request.headers.get("X-Subdomain");
  if (forwardedSubdomain) {
    console.log("[subdomain] Found X-Subdomain header:", forwardedSubdomain);
    return forwardedSubdomain;
  }

  // Parse from hostname (handles Traefik X-Forwarded-Host)
  const hostWithoutPort = getHostname(request);

  // Use CORE_DOMAIN from environment
  const appDomain = process.env.CORE_DOMAIN || "secretlobby.co";

  console.log("[subdomain] Checking if", hostWithoutPort, "ends with", `.${appDomain}`);

  // Check if this is a subdomain of our app domain
  if (hostWithoutPort.endsWith(`.${appDomain}`)) {
    const subdomain = hostWithoutPort.replace(`.${appDomain}`, "");
    console.log("[subdomain] Extracted subdomain:", subdomain);
    // Ignore www and empty subdomains
    if (subdomain && subdomain !== "www") {
      return subdomain;
    }
  }

  console.log("[subdomain] No subdomain found");
  return null;
}

/**
 * Check if the hostname is a custom domain (not our app domain)
 */
export function isCustomDomain(request: Request): boolean {
  const hostWithoutPort = getHostname(request);

  // Use CORE_DOMAIN from environment
  const appDomain = process.env.CORE_DOMAIN || "secretlobby.co";

  return (
    !hostWithoutPort.endsWith(`.${appDomain}`) &&
    hostWithoutPort !== appDomain &&
    hostWithoutPort !== `www.${appDomain}` &&
    hostWithoutPort !== "localhost"
  );
}

/**
 * Extract a potential lobby slug from the URL path.
 * URLs like /my-lobby or /my-lobby/page become lobby slug "my-lobby"
 */
function extractLobbySlugFromPath(request: Request): string | null {
  const url = new URL(request.url);
  const pathParts = url.pathname.split("/").filter(Boolean);

  // First path segment could be a lobby slug
  if (pathParts.length > 0) {
    const potentialSlug = pathParts[0];
    // Exclude known routes that aren't lobby slugs. "auth" carries the
    // magic-link consume + request-link routes (see auth.* files in
    // app/routes); treating it as a lobby slug would break those flows
    // on the default lobby URL.
    const excludedPaths = ["api", "assets", "auth", "favicon.ico", "robots.txt", "sitemap.xml", "logout", "exit-preview"];
    if (!excludedPaths.includes(potentialSlug)) {
      return potentialSlug;
    }
  }

  return null;
}

/**
 * An unpublished lobby is only visible with a preview token minted for that
 * exact lobby + account. Returns the lobby (or null when the gate rejects it)
 * and whether preview mode is active.
 */
function applyPreviewGate<T extends { id: string; isPublished: boolean }>(
  lobby: T | null,
  accountId: string,
  previewTokenInfo: { lobbyId: string; accountId: string } | null,
): { lobby: T | null; isPreview: boolean } {
  if (!lobby || lobby.isPublished) return { lobby, isPreview: false };

  if (
    previewTokenInfo &&
    previewTokenInfo.lobbyId === lobby.id &&
    previewTokenInfo.accountId === accountId
  ) {
    console.log("[subdomain] Preview mode enabled for lobby:", lobby.id);
    return { lobby, isPreview: true };
  }

  console.log("[subdomain] Lobby is unpublished and no valid preview token");
  return { lobby: null, isPreview: false };
}

/**
 * Resolve the tenant (account + lobby) from the request.
 * Used in loaders to filter data by band_id.
 *
 * URL structure:
 * - {lobby}.secretlobby.co → that lobby (Lobby.slug is globally unique)
 * - {account}.secretlobby.co → legacy fallback: the account's default lobby
 * - {account}.secretlobby.co/{lobbySlug} → legacy fallback: specific lobby
 * - custom-domain.com → lobby assigned to that domain
 * - custom-domain.com/{lobbySlug} → specific lobby on custom domain
 *
 * Preview mode:
 * - If ?preview={token} is present, validates the token and allows viewing unpublished lobbies
 */
export async function resolveTenant(request: Request): Promise<TenantContext> {
  const subdomain = extractSubdomain(request);
  const customDomain = isCustomDomain(request);
  const lobbySlugFromPath = extractLobbySlugFromPath(request);
  const previewTokenInfo = getPreviewToken(request);

  console.log("[subdomain] Subdomain:", subdomain);
  console.log("[subdomain] Custom domain:", customDomain);
  console.log("[subdomain] Lobby slug from path:", lobbySlugFromPath);
  console.log("[subdomain] Preview token valid:", !!previewTokenInfo);

  // Try subdomain resolution first.
  //
  // `Lobby.slug` is the subdomain ({lobby}.secretlobby.co) and is globally
  // unique, so it is resolved first. The legacy {account}.secretlobby.co form
  // is kept as a fallback for accounts that have not been migrated yet; it
  // serves the account's default lobby, optionally overridden by a path slug.
  if (subdomain) {
    const lobbyBySlug = await prisma.lobby.findUnique({
      where: { slug: subdomain },
      include: { account: { select: ACCOUNT_SELECT } },
    });

    if (lobbyBySlug) {
      const { account, ...lobby } = lobbyBySlug;
      const { lobby: resolved, isPreview } = applyPreviewGate(
        lobby,
        account.id,
        previewTokenInfo,
      );

      return {
        account: account as any,
        lobby: resolved,
        subdomain,
        lobbySlug: lobby.slug,
        isCustomDomain: false,
        isPreview,
      };
    }

    const account = await prisma.account.findUnique({
      where: { slug: subdomain },
      select: { ...ACCOUNT_SELECT, lobbies: true },
    });

    if (account) {
      let lobby: (typeof account.lobbies)[number] | null = null;

      if (lobbySlugFromPath) {
        lobby = account.lobbies.find((l) => l.slug === lobbySlugFromPath) || null;
      }

      if (!lobby) {
        lobby = account.lobbies.find((l) => l.isDefault) || account.lobbies[0] || null;
      }

      const { lobby: resolved, isPreview } = applyPreviewGate(
        lobby,
        account.id,
        previewTokenInfo,
      );

      return {
        account: account as any,
        lobby: resolved,
        subdomain,
        lobbySlug: lobbySlugFromPath,
        isCustomDomain: false,
        isPreview,
      };
    }
  }

  // Try custom domain resolution
  if (customDomain) {
    const hostname = getHostname(request);

    const domain = await prisma.domain.findUnique({
      where: {
        domain: hostname,
        status: "VERIFIED",
      },
      select: {
        id: true,
        domain: true,
        status: true,
        lobbyId: true, // Check for per-lobby domain
        account: {
          select: { ...ACCOUNT_SELECT, lobbies: true },
        },
      },
    });

    if (domain?.account) {
      // Find the correct lobby
      let lobby = null;
      let isPreview = false;

      // If domain is assigned to a specific lobby, use that
      if (domain.lobbyId) {
        lobby = domain.account.lobbies.find((l) => l.id === domain.lobbyId) || null;
      }

      // Otherwise check path-based slug
      if (!lobby && lobbySlugFromPath) {
        lobby = domain.account.lobbies.find((l) => l.slug === lobbySlugFromPath) || null;
      }

      // Fall back to default lobby
      if (!lobby) {
        lobby = domain.account.lobbies.find((l) => l.isDefault) || domain.account.lobbies[0] || null;
      }

      const gated = applyPreviewGate(lobby, domain.account.id, previewTokenInfo);
      lobby = gated.lobby;
      isPreview = gated.isPreview;

      return {
        account: domain.account as any,
        lobby,
        subdomain: null,
        lobbySlug: lobbySlugFromPath,
        isCustomDomain: true,
        isPreview,
      };
    }
  }

  return {
    account: null,
    lobby: null,
    subdomain,
    lobbySlug: lobbySlugFromPath,
    isCustomDomain: customDomain,
    isPreview: false,
  };
}

/**
 * Require a valid tenant or throw a 404 response.
 */
export async function requireTenant(request: Request): Promise<{
  account: Account;
  lobby: Lobby;
  subdomain: string | null;
  lobbySlug: string | null;
  isCustomDomain: boolean;
  isPreview: boolean;
}> {
  const tenant = await resolveTenant(request);

  if (!tenant.account) {
    throw new Response("Band not found", { status: 404 });
  }

  if (!tenant.lobby) {
    throw new Response("Lobby not found", { status: 404 });
  }

  return {
    account: tenant.account,
    lobby: tenant.lobby,
    subdomain: tenant.subdomain,
    lobbySlug: tenant.lobbySlug,
    isCustomDomain: tenant.isCustomDomain,
    isPreview: tenant.isPreview,
  };
}
