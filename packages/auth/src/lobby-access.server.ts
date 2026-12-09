// Lobby access control: identity + policy logic.
// -----------------------------------------------------------------------------
// Companion to lobby-password.server.ts. This module owns the runtime
// decisions for two orthogonal axes on each Lobby:
//
//   * accessPolicy:   PUBLIC | EMAIL_REQUIRED | INVITE_ONLY | DOMAIN_ALLOWLIST
//   * identity flags: identityEmail (magic link) and identityGoogle (OAuth)
//
// Plus the password gate (passwordRequired) which composes on top.
//
// What lives here:
//
//   - Pure helpers (no DB): normalizeEmail, extractEmailDomain,
//     isDomainAllowed.
//   - checkLobbyAccess(lobby, email): the single decision point for
//     "should this email be allowed in?" — reads the LobbyUser invite
//     list when policy = INVITE_ONLY. Use it from every place that
//     accepts an identified visitor (magic-link request, magic-link
//     consume, Google callback). Centralizing it avoids drift between
//     the routes.
//   - issueLobbyMagicLink / consumeLobbyMagicLink: token lifecycle.
//     Tokens are 32 random bytes hex, single-use, with a 7-day TTL.
//     On consume the token is cleared (so a forwarded link is dead),
//     the LobbyUser is marked ACTIVE, and firstLoginAt / lastSeenAt
//     are set. The lobby-scoped session cookie that keeps them logged
//     in is the caller's responsibility — see authenticateForLobby.
//
// What does NOT live here:
//
//   - Email rendering / sending: callers obtain the token from
//     issueLobbyMagicLink and hand it to one of the @secretlobby/email
//     senders (sendLobbyMagicLinkEmail or sendLobbyInvitationEmail).
//     Keeps the helper testable without mocking SMTP.
//   - Session cookies: see session.server.ts (authenticateForLobby).

import { randomBytes } from "node:crypto";
import { prisma, type Lobby, type LobbyUser } from "@secretlobby/db";

// 7-day TTL matches the existing platform Invitation flow and gives
// people time to find the email in spam without leaving links live for
// weeks. Each link is also single-use — once consumed the token row is
// cleared, so the "fresh link" flow is the only way back in on a new
// device.
export const LOBBY_MAGIC_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Lobby-scoped session cookie length. 30 days = the visitor doesn't have
// to keep hitting "send me a new link" every visit. Independent of the
// magic-link TTL above; the URL dies on first click regardless.
export const LOBBY_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// How long a lobby-password verification (the shared-password POST that
// gates Google sign-in when `passwordRequired` is on) stays valid in
// the session before the visitor has to re-enter it. 5 minutes covers
// the full OAuth round-trip with comfortable headroom on a slow Google
// login screen but is short enough that a stolen session cookie can't
// be replayed an hour later. See auth.google.finish for enforcement.
export const LOBBY_PASSWORD_VERIFICATION_TTL_MS = 5 * 60 * 1000;

const TOKEN_BYTES = 32; // 64 hex chars — matches Invitation.code length

// RFC 5321/5322 is too permissive for our purposes; we just need a sane
// "looks like an email, has exactly one @, has a domain with a dot."
// Anything that passes this still gets a magic link emailed, which is
// the real verification.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// =============================================================================
// Pure helpers
// =============================================================================

/** Lowercase + trim. Always call before storing or comparing emails. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** True iff `email` looks vaguely like an email address. */
export function isValidEmailShape(email: string): boolean {
  return EMAIL_SHAPE.test(email);
}

/**
 * Returns the lowercased domain portion of an email, or null if the input
 * isn't a well-formed email. Callers should normalize first.
 */
export function extractEmailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return domain.length > 0 ? domain : null;
}

/**
 * True iff the email's domain matches any of `allowedDomains` (also
 * case-insensitive). An empty allow-list returns false — callers should
 * gate this behind the accessPolicy = DOMAIN_ALLOWLIST check.
 */
export function isDomainAllowed(
  email: string,
  allowedDomains: readonly string[],
): boolean {
  if (allowedDomains.length === 0) return false;
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  return allowedDomains.some((d) => d.trim().toLowerCase() === domain);
}

export type LobbySignInShape = Pick<
  Lobby,
  "accessPolicy" | "identityEmail" | "identityGoogle" | "passwordRequired"
>;

/**
 * The identity methods that actually apply to a lobby, after the access
 * policy has had its say:
 *
 *   - PUBLIC ignores the identity flags entirely. "Public" means no sign-in;
 *     a stale `identityEmail` left behind by a previous "Email required"
 *     choice must not put an email wall in front of a public lobby.
 *   - EMAIL_REQUIRED always implies email identity.
 *   - Every other policy uses the stored flags as-is.
 */
export function effectiveLobbyIdentity(lobby: LobbySignInShape): {
  identityEmail: boolean;
  identityGoogle: boolean;
} {
  if (lobby.accessPolicy === "PUBLIC") {
    return { identityEmail: false, identityGoogle: false };
  }
  return {
    identityEmail: lobby.identityEmail || lobby.accessPolicy === "EMAIL_REQUIRED",
    identityGoogle: lobby.identityGoogle,
  };
}

/**
 * True iff an unauthenticated visitor must sign in (password and/or
 * identity) before seeing the lobby. The password gate composes with any
 * policy; identity methods only count for non-PUBLIC policies.
 */
export function lobbyRequiresSignIn(lobby: LobbySignInShape): boolean {
  const { identityEmail, identityGoogle } = effectiveLobbyIdentity(lobby);
  return lobby.passwordRequired || identityEmail || identityGoogle;
}

// =============================================================================
// Access decision
// =============================================================================

export type LobbyAccessCheck =
  | { allowed: true }
  | {
      allowed: false;
      reason: "invalid_email" | "not_invited" | "domain_not_allowed" | "not_approved";
    };

/**
 * True iff a LobbyUser row counts as "let in by an admin" for the gated
 * policies (INVITE_ONLY, REQUEST_ACCESS):
 *
 *   - status is PENDING or ACTIVE (never REQUESTED / DENIED), AND
 *   - an admin touched it: `invitedAt` is stamped by every admin invite
 *     (addLobbyInvitee, issueLobbyMagicLink with invitedByUserId) and
 *     `reviewedAt` by approveAccessRequest.
 *
 * Self-service sign-in (magic link or Google while the lobby was open)
 * creates PENDING/ACTIVE rows with neither stamp, so they don't qualify.
 */
export function isAdminSanctionedLobbyUser(row: {
  status: LobbyUser["status"];
  invitedAt: Date | null;
  reviewedAt: Date | null;
}): boolean {
  if (row.status !== "ACTIVE" && row.status !== "PENDING") return false;
  return row.invitedAt !== null || row.reviewedAt !== null;
}

/** Statuses a self-service sign-in (magic link, Google) must never admit or
 * overwrite: an access request still awaiting review, or one an admin
 * rejected. Only an admin action (approve / invite) moves a row out. */
export function isBlockedLobbyUserStatus(status: LobbyUser["status"]): boolean {
  return status === "REQUESTED" || status === "DENIED";
}

// Caller can pass either a full Lobby row or just the access-control
// fields it cares about — keeps loaders from over-fetching.
export type LobbyAccessShape = Pick<
  Lobby,
  "id" | "accessPolicy" | "allowedDomains"
>;

/**
 * Decide whether `email` is allowed into the given lobby under its
 * current accessPolicy. Reads the LobbyUser invite list when needed.
 *
 * Call this from every entry point that accepts an identified visitor:
 *   - issuing a magic link
 *   - completing a Google sign-in
 *   - consuming a magic link (belt-and-suspenders; the policy may have
 *     changed between issue and click)
 *
 * For PUBLIC lobbies this is effectively a no-op other than the email
 * shape check.
 */
export async function checkLobbyAccess(
  lobby: LobbyAccessShape,
  email: string,
): Promise<LobbyAccessCheck> {
  const normalized = normalizeEmail(email);
  if (!isValidEmailShape(normalized)) {
    return { allowed: false, reason: "invalid_email" };
  }

  switch (lobby.accessPolicy) {
    case "PUBLIC":
    case "EMAIL_REQUIRED":
      return { allowed: true };

    case "DOMAIN_ALLOWLIST":
      return isDomainAllowed(normalized, lobby.allowedDomains)
        ? { allowed: true }
        : { allowed: false, reason: "domain_not_allowed" };

    case "INVITE_ONLY": {
      // Status matters, not mere existence — and so does who put the row
      // there. A visitor can create their own LobbyUser row: REQUESTED via
      // requestLobbyAccess, and PENDING/ACTIVE via a self-service magic link
      // or Google sign-in while the lobby was PUBLIC / EMAIL_REQUIRED /
      // DOMAIN_ALLOWLIST. Those must not count as an invite once the lobby
      // switches to INVITE_ONLY. See isAdminSanctionedLobbyUser.
      const existing = await prisma.lobbyUser.findUnique({
        where: { lobbyId_email: { lobbyId: lobby.id, email: normalized } },
        select: { status: true, invitedAt: true, reviewedAt: true },
      });
      return existing && isAdminSanctionedLobbyUser(existing)
        ? { allowed: true }
        : { allowed: false, reason: "not_invited" };
    }

    case "REQUEST_ACCESS": {
      // An approved requester is moved to PENDING (admin approved, hasn't
      // signed in yet) and then ACTIVE on first sign-in — both count as
      // "in." A row that's still REQUESTED (awaiting review) or DENIED
      // (admin rejected it) must NOT get in, and neither may a row the
      // visitor created themselves before the lobby switched to request
      // access (see isAdminSanctionedLobbyUser).
      const existing = await prisma.lobbyUser.findUnique({
        where: { lobbyId_email: { lobbyId: lobby.id, email: normalized } },
        select: { status: true, invitedAt: true, reviewedAt: true },
      });
      return existing && isAdminSanctionedLobbyUser(existing)
        ? { allowed: true }
        : { allowed: false, reason: "not_approved" };
    }
  }
}

// =============================================================================
// Magic-link lifecycle
// =============================================================================

export interface IssueMagicLinkOptions {
  lobbyId: string;
  email: string;
  /** Set when an admin is pre-inviting; ignored on visitor-initiated requests. */
  invitedByUserId?: string;
  /** Override the default TTL (rarely needed; tests use it). */
  ttlMs?: number;
}

export interface IssuedMagicLink {
  /** Plaintext token to embed in the URL. Persisted as-is on the row. */
  token: string;
  expiresAt: Date;
  lobbyUser: LobbyUser;
}

/**
 * Upsert a LobbyUser for (lobbyId, email) and stamp a fresh magic-link
 * token on it. Any previous outstanding token on this row is overwritten —
 * one live link per user at a time.
 *
 * Does NOT enforce checkLobbyAccess. Caller must run that first; admins
 * pre-inviting bypass the policy check, public-mode visitors don't.
 */
export async function issueLobbyMagicLink({
  lobbyId,
  email,
  invitedByUserId,
  ttlMs = LOBBY_MAGIC_LINK_TTL_MS,
}: IssueMagicLinkOptions): Promise<IssuedMagicLink> {
  const normalized = normalizeEmail(email);
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  const expiresAt = new Date(Date.now() + ttlMs);
  const now = new Date();

  const lobbyUser = await prisma.lobbyUser.upsert({
    where: { lobbyId_email: { lobbyId, email: normalized } },
    create: {
      lobbyId,
      email: normalized,
      magicLinkToken: token,
      magicLinkExpiresAt: expiresAt,
      magicLinkSentAt: now,
      invitedByUserId: invitedByUserId ?? null,
      invitedAt: invitedByUserId ? now : null,
    },
    update: {
      magicLinkToken: token,
      magicLinkExpiresAt: expiresAt,
      magicLinkSentAt: now,
      // Only stamp invitedBy when transitioning from nothing — keeps the
      // attribution stable across re-sends.
      ...(invitedByUserId
        ? {
            invitedByUserId,
            invitedAt: now,
          }
        : {}),
    },
  });

  return { token, expiresAt, lobbyUser };
}

export type PeekMagicLinkResult =
  | { ok: true; lobbyUser: LobbyUser }
  | { ok: false; reason: "not_found" | "expired" | "not_approved" };

export type ConsumeMagicLinkResult = PeekMagicLinkResult;

/**
 * Look up a live magic link WITHOUT consuming it, so the caller can run
 * checkLobbyAccess against the row's lobby before anything is written.
 * Refuses (and kills the token of) rows whose status is REQUESTED or
 * DENIED — see isBlockedLobbyUserStatus.
 */
export async function peekLobbyMagicLink(token: string): Promise<PeekMagicLinkResult> {
  if (!token) return { ok: false, reason: "not_found" };

  const row = await prisma.lobbyUser.findUnique({
    where: { magicLinkToken: token },
  });
  if (!row) return { ok: false, reason: "not_found" };

  if (!row.magicLinkExpiresAt || row.magicLinkExpiresAt.getTime() < Date.now()) {
    // Expired — drop the dead token so future lookups short-circuit.
    await prisma.lobbyUser.update({
      where: { id: row.id },
      data: {
        magicLinkToken: null,
        magicLinkExpiresAt: null,
      },
    });
    return { ok: false, reason: "expired" };
  }

  if (isBlockedLobbyUserStatus(row.status)) {
    await prisma.lobbyUser.updateMany({
      where: { id: row.id, magicLinkToken: token },
      data: { magicLinkToken: null, magicLinkExpiresAt: null },
    });
    return { ok: false, reason: "not_approved" };
  }

  return { ok: true, lobbyUser: row };
}

/**
 * Validate a token (see peekLobbyMagicLink), then clear it and mark the
 * user ACTIVE. Returns the post-update row on success.
 *
 * Never admits — or overwrites — a REQUESTED or DENIED row: a fresh link
 * obtained while the lobby was open must not turn a pending or rejected
 * access request into an approved member. The status guard is repeated in
 * the write itself so a concurrent deny can't slip between read and write.
 *
 * Callers must run checkLobbyAccess BEFORE consuming (peek first), so a
 * refused visitor's row isn't stamped ACTIVE.
 *
 * Single-use semantics: the token field is cleared on consume (the write
 * is conditional on the token still being there), so a forwarded link —
 * or a second, concurrent click — returns `not_found`.
 */
export async function consumeLobbyMagicLink(
  token: string,
): Promise<ConsumeMagicLinkResult> {
  const peeked = await peekLobbyMagicLink(token);
  if (!peeked.ok) return peeked;
  const row = peeked.lobbyUser;

  const now = new Date();
  const { count } = await prisma.lobbyUser.updateMany({
    where: {
      id: row.id,
      magicLinkToken: token,
      status: { in: ["PENDING", "ACTIVE"] },
    },
    data: {
      magicLinkToken: null,
      magicLinkExpiresAt: null,
      status: "ACTIVE",
      firstLoginAt: row.firstLoginAt ?? now,
      lastSeenAt: now,
    },
  });
  if (count === 0) return { ok: false, reason: "not_found" };

  const updated = await prisma.lobbyUser.findUnique({ where: { id: row.id } });
  if (!updated) return { ok: false, reason: "not_found" };

  return { ok: true, lobbyUser: updated };
}

// =============================================================================
// Access requests (accessPolicy = REQUEST_ACCESS)
// =============================================================================

export interface RequestLobbyAccessOptions {
  lobbyId: string;
  email: string;
  /** Visitor-supplied display name — optional, shown to the reviewing admin. */
  name?: string;
  /** Visitor-supplied short note — optional, shown to the reviewing admin. */
  message?: string;
}

export type RequestLobbyAccessResult =
  | { ok: true; created: boolean }
  | { ok: false; reason: "invalid_email" | "already_denied" };

/**
 * Upsert a LobbyUser for (lobbyId, email) into the REQUESTED state so an
 * admin can review it. Callers (the public lobby login page) must rate
 * limit this — see RATE_LIMIT_CONFIGS.LOBBY_ACCESS_REQUEST — and should
 * show a neutral confirmation regardless of the result, the same way
 * handleMagicLinkRequest does, so this can't be used to enumerate who
 * already has access.
 *
 * Deliberately does NOT downgrade someone who already has access:
 *   - ACTIVE / PENDING: no-op (`created: false`). They're already in, or
 *     already approved and waiting on their first sign-in — re-submitting
 *     the form must not knock them back to REQUESTED.
 *   - DENIED: terminal. We don't silently flip it back to REQUESTED (that
 *     would let a rejected visitor re-trigger an admin notification email
 *     on every resubmit) and report `already_denied` so the caller can
 *     choose not to re-email the admins, while still showing the visitor
 *     the same neutral success message.
 *   - REQUESTED: refresh the request metadata (name/message may have
 *     changed) but stay a no-op as far as "created" goes.
 */
export async function requestLobbyAccess({
  lobbyId,
  email,
  name,
  message,
}: RequestLobbyAccessOptions): Promise<RequestLobbyAccessResult> {
  const normalized = normalizeEmail(email);
  if (!isValidEmailShape(normalized)) {
    return { ok: false, reason: "invalid_email" };
  }

  const trimmedName = name?.trim() || null;
  const trimmedMessage = message?.trim() || null;

  const existing = await prisma.lobbyUser.findUnique({
    where: { lobbyId_email: { lobbyId, email: normalized } },
    select: { id: true, status: true },
  });

  if (existing) {
    if (existing.status === "ACTIVE" || existing.status === "PENDING") {
      return { ok: true, created: false };
    }
    if (existing.status === "DENIED") {
      return { ok: false, reason: "already_denied" };
    }
    // status === "REQUESTED" — same request, refresh the metadata + timestamp.
    await prisma.lobbyUser.update({
      where: { id: existing.id },
      data: {
        requestedAt: new Date(),
        requestName: trimmedName,
        requestMessage: trimmedMessage,
      },
    });
    return { ok: true, created: false };
  }

  await prisma.lobbyUser.create({
    data: {
      lobbyId,
      email: normalized,
      status: "REQUESTED",
      requestedAt: new Date(),
      requestName: trimmedName,
      requestMessage: trimmedMessage,
    },
  });
  return { ok: true, created: true };
}

/**
 * Update lastSeenAt without touching status. Called from session
 * middleware on each authenticated lobby request — cheap, but keep it on
 * the request path only when worthwhile (e.g. once per N requests).
 */
export async function touchLobbyUser(lobbyUserId: string): Promise<void> {
  await prisma.lobbyUser.update({
    where: { id: lobbyUserId },
    data: { lastSeenAt: new Date() },
  });
}
