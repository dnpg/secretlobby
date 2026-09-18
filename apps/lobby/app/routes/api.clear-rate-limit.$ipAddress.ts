import type { Route } from "./+types/api.clear-rate-limit.$ipAddress";

/**
 * API endpoint to clear in-memory rate limits for a specific IP
 * Called by super-admin when unblocking an IP
 */
let loggedMissingSecret = false;

export async function loader({ params, request }: Route.LoaderArgs) {
  // NB: the exported helper is `clearRateLimitsForIP` — the previous name
  // referenced here (`clearInMemoryRateLimitsForIP`) does not exist on the
  // package and would have thrown at runtime.
  const { clearRateLimitsForIP } = await import("@secretlobby/auth/rate-limit");

  // Security: Only allow requests with a secret token configured via env.
  // Fail closed — never fall back to a hardcoded default secret.
  const secretToken = process.env.ADMIN_API_SECRET;
  if (!secretToken) {
    if (!loggedMissingSecret) {
      console.error("[api.clear-rate-limit] ADMIN_API_SECRET is not set; refusing all requests");
      loggedMissingSecret = true;
    }
    return new Response("Not Found", { status: 404 });
  }

  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${secretToken}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const ipAddress = params.ipAddress;
  if (!ipAddress) {
    return new Response("IP address required", { status: 400 });
  }

  // Clear rate limits for this IP
  await clearRateLimitsForIP(ipAddress);

  return new Response(
    JSON.stringify({ success: true, message: `Cleared rate limits for ${ipAddress}` }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }
  );
}
