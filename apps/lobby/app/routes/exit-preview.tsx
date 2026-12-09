import { redirect } from "react-router";
import type { Route } from "./+types/exit-preview";
import { getClearPreviewCookieHeader } from "~/lib/subdomain.server";
import { safeRedirect } from "~/lib/safe-redirect";

/**
 * Clears the preview cookie and redirects so the user exits preview mode.
 * Without the cookie, the next load will resolve tenant without preview (unpublished lobbies show not found).
 */
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  // Only same-origin paths: `?redirect=` is attacker-controllable.
  const redirectTo = safeRedirect(url.searchParams.get("redirect"));
  return redirect(redirectTo, {
    headers: { "Set-Cookie": getClearPreviewCookieHeader() },
  });
}
