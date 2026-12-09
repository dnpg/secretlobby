// Magic-link consume route.
//
// Visitors arrive here from a one-time URL in either:
//   - the "sign-in to <lobby>" email (PUBLIC + identityEmail)
//   - the admin invitation email (INVITE_ONLY)
//
// Loader-only. We peek at the token (without consuming it), look up the
// Lobby the token was issued for (the URL only tells us the *account*,
// since the magic-link URL doesn't carry a lobby slug), check the current
// access policy, and only THEN consume the token (single-use, marks the
// visitor ACTIVE), bind the session to the visitor's LobbyUser row, and
// redirect to the right lobby path. Checking before consuming matters:
// consuming stamps the row ACTIVE, which must never happen for a visitor
// the policy refuses.
//
// Failure paths bounce back to the lobby's canonical URL (`/` for the
// default lobby, `/<slug>` otherwise) with `?reason=<code>` — _index
// surfaces the matching banner above the sign-in form. We never expose
// the consume URL to the user beyond the brief redirect.

import { redirect } from "react-router";
import type { Route } from "./+types/auth.magic.$token";
import { authenticateForLobby } from "@secretlobby/auth";
import {
  peekLobbyMagicLink,
  consumeLobbyMagicLink,
  checkLobbyAccess,
} from "@secretlobby/auth/lobby-access";
import { prisma } from "@secretlobby/db";
import { resolveTenant } from "~/lib/subdomain.server";

export async function loader({ request, params }: Route.LoaderArgs) {
  const token = params.token;
  if (!token) {
    throw redirect("/?reason=missing_token");
  }

  // The URL only resolves the *account* (subdomain or custom domain).
  // We use the LobbyUser row to find the actual lobby that issued the
  // token, then verify it belongs to this account.
  const tenant = await resolveTenant(request);
  if (!tenant.account) {
    throw redirect("/");
  }

  const result = await peekLobbyMagicLink(token);
  if (!result.ok) {
    // not_found covers both "never existed" and "already consumed" — we
    // collapse them so a forwarder can't tell whether the legit recipient
    // clicked first. We don't know the lobby slug from a failed lookup,
    // so the visitor lands on the account's default lobby and can
    // re-request from there if needed. not_approved = the row is an access
    // request still awaiting review, or one an admin denied.
    const reason =
      result.reason === "expired"
        ? "expired"
        : result.reason === "not_approved"
          ? "not_authorized"
          : "used_or_invalid";
    throw redirect(`/?reason=${reason}`);
  }

  const lobby = await prisma.lobby.findUnique({
    where: { id: result.lobbyUser.lobbyId },
    select: {
      id: true,
      slug: true,
      isDefault: true,
      accountId: true,
      accessPolicy: true,
      allowedDomains: true,
    },
  });
  if (!lobby || lobby.accountId !== tenant.account.id) {
    throw redirect("/?reason=lobby_mismatch");
  }

  // Helper for the rest of the failure paths — we now know the lobby's
  // canonical path so we can land the visitor exactly where they were
  // trying to go.
  const lobbyHome = lobby.isDefault ? "/" : `/${lobby.slug}`;

  // Re-run the policy check before consuming. Guards against the admin
  // tightening the policy between issue and click (e.g. removing a domain
  // from the allowlist, or switching to request-access / invite-only).
  const allowed = await checkLobbyAccess(
    {
      id: lobby.id,
      accessPolicy: lobby.accessPolicy,
      allowedDomains: lobby.allowedDomains,
    },
    result.lobbyUser.email,
  );
  if (!allowed.allowed) {
    throw redirect(`${lobbyHome}?reason=not_authorized`);
  }

  const consumed = await consumeLobbyMagicLink(token);
  if (!consumed.ok) {
    const reason =
      consumed.reason === "expired"
        ? "expired"
        : consumed.reason === "not_approved"
          ? "not_authorized"
          : "used_or_invalid";
    throw redirect(`${lobbyHome}?reason=${reason}`);
  }

  return authenticateForLobby(request, lobby.id, lobbyHome, consumed.lobbyUser.id);
}

// Route renders nothing — loader always throws a redirect.
export default function MagicLinkConsumeRoute() {
  return null;
}
