import { prisma } from "@secretlobby/db";
import { normalizeEmail, isValidEmailShape } from "@secretlobby/auth/lobby-access";

// =============================================================================
// Lobby Access Settings
// =============================================================================

export interface UpdateLobbyAccessInput {
  accessPolicy:
    | "PUBLIC"
    | "EMAIL_REQUIRED"
    | "INVITE_ONLY"
    | "DOMAIN_ALLOWLIST"
    | "REQUEST_ACCESS";
  identityEmail: boolean;
  identityGoogle: boolean;
  passwordRequired: boolean;
  allowedDomains: string[];
}

export type UpdateLobbyAccessResult =
  | { ok: true }
  | { ok: false; error: "identity_required" | "domains_required" | "domain_invalid" };

/**
 * Save the access-control flags for a lobby. Performs the validation
 * that the schema can't (non-PUBLIC policy needs at least one identity
 * method; DOMAIN_ALLOWLIST needs at least one domain) and normalizes
 * the domain list (lowercase + trim + dedupe).
 */
export async function updateLobbyAccessSettings(
  lobbyId: string,
  input: UpdateLobbyAccessInput,
): Promise<UpdateLobbyAccessResult> {
  if (
    input.accessPolicy !== "PUBLIC" &&
    input.accessPolicy !== "EMAIL_REQUIRED" &&
    !input.identityEmail &&
    !input.identityGoogle
  ) {
    return { ok: false, error: "identity_required" };
  }

  // Normalize and validate domains. Shape: bare hostname; we don't
  // allow URLs or wildcards in v1. "Acme.com" → "acme.com" via toLower.
  const normalizedDomains = Array.from(
    new Set(
      input.allowedDomains
        .map((d) => d.trim().toLowerCase())
        .filter((d) => d.length > 0),
    ),
  );
  for (const d of normalizedDomains) {
    // Loose check — must have a dot, only allowed chars. Catches obvious
    // typos and pasted URLs without being a strict RFC parser.
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) {
      return { ok: false, error: "domain_invalid" };
    }
  }
  if (input.accessPolicy === "DOMAIN_ALLOWLIST" && normalizedDomains.length === 0) {
    return { ok: false, error: "domains_required" };
  }

  // EMAIL_REQUIRED *is* email identity — that's why it's exempt from the
  // identity check above. Persist the flag to match, so the login page and the
  // magic-link handler don't disagree about whether email sign-in is on.
  //
  // PUBLIC means no sign-in, so it clears both identity flags. Without this,
  // "Email required" -> "Public" left identityEmail = true behind and the
  // lobby kept showing the email wall.
  const isPublic = input.accessPolicy === "PUBLIC";
  const identityEmail = isPublic
    ? false
    : input.accessPolicy === "EMAIL_REQUIRED"
      ? true
      : input.identityEmail;
  const identityGoogle = isPublic ? false : input.identityGoogle;

  await prisma.lobby.update({
    where: { id: lobbyId },
    data: {
      accessPolicy: input.accessPolicy,
      identityEmail,
      identityGoogle,
      passwordRequired: input.passwordRequired,
      allowedDomains: normalizedDomains,
    },
  });

  return { ok: true };
}

// =============================================================================
// Lobby Invitee Management (LobbyUser rows)
// =============================================================================

export type AddInviteeResult =
  | { ok: true; created: boolean; lobbyUserId: string }
  | { ok: false; error: "invalid_email" };

/**
 * Upsert a LobbyUser for (lobbyId, email). Existing rows are left as-is
 * apart from refreshing invitedBy/invitedAt — admins shouldn't be able
 * to flip a user back to PENDING by re-adding them, but we do want to
 * mark "yes, an admin re-vouched."
 */
export async function addLobbyInvitee(
  lobbyId: string,
  rawEmail: string,
  invitedByUserId: string,
): Promise<AddInviteeResult> {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmailShape(email)) {
    return { ok: false, error: "invalid_email" };
  }

  const existing = await prisma.lobbyUser.findUnique({
    where: { lobbyId_email: { lobbyId, email } },
    select: { id: true, status: true },
  });

  if (existing) {
    // An admin explicitly inviting someone overrides an earlier request
    // decision. Without this, inviting a previously DENIED address looks like
    // it worked ("already on list") and mails a magic link, but checkLobbyAccess
    // keeps refusing them forever. REQUESTED is promoted for the same reason:
    // the invite IS the approval. ACTIVE is left alone so a returning member is
    // never knocked back to PENDING.
    const promote =
      existing.status === "DENIED" || existing.status === "REQUESTED";

    await prisma.lobbyUser.update({
      where: { id: existing.id },
      data: {
        invitedByUserId,
        invitedAt: new Date(),
        ...(promote
          ? { status: "PENDING" as const, reviewedAt: new Date(), reviewedByUserId: invitedByUserId }
          : {}),
      },
    });
    return { ok: true, created: false, lobbyUserId: existing.id };
  }

  const created = await prisma.lobbyUser.create({
    data: {
      lobbyId,
      email,
      status: "PENDING",
      invitedByUserId,
      invitedAt: new Date(),
    },
    select: { id: true },
  });
  return { ok: true, created: true, lobbyUserId: created.id };
}

export async function removeLobbyInvitee(lobbyUserId: string, lobbyId: string) {
  // The lobbyId scope guards against an admin from one account deleting
  // a row from another (router-level auth already does, but defense in
  // depth at the data layer is cheap).
  return prisma.lobbyUser.deleteMany({
    where: { id: lobbyUserId, lobbyId },
  });
}

// =============================================================================
// Access Requests (accessPolicy = REQUEST_ACCESS)
// =============================================================================

export type ApproveAccessRequestResult =
  | { ok: true }
  | { ok: false; error: "not_found" | "mail_failed" };

/**
 * Approve a pending REQUEST_ACCESS row: flip it from REQUESTED to
 * PENDING (admin invited them; they haven't signed in yet — same status
 * an admin-added invitee starts in), stamp the review fields, mint a
 * magic link, and email it to the requester.
 *
 * Scoped by lobbyId via updateMany + count check (see team.server.ts for
 * the same pattern) so an admin from one account can't approve a row
 * belonging to another account's lobby.
 *
 * If the status flip lands but the email fails to send, we still return
 * `ok: false` (so the caller can surface it) but leave the row in
 * PENDING with a live magic-link token — the admin can retry via the
 * existing "Resend" action on the invitee row.
 */
export async function approveAccessRequest(
  lobbyUserId: string,
  lobbyId: string,
  reviewerUserId: string,
): Promise<ApproveAccessRequestResult> {
  const { count } = await prisma.lobbyUser.updateMany({
    where: { id: lobbyUserId, lobbyId, status: "REQUESTED" },
    data: {
      status: "PENDING",
      reviewedAt: new Date(),
      reviewedByUserId: reviewerUserId,
    },
  });
  if (count === 0) return { ok: false, error: "not_found" };

  const [lobbyUser, lobby] = await Promise.all([
    prisma.lobbyUser.findUnique({
      where: { id: lobbyUserId },
      select: { email: true },
    }),
    prisma.lobby.findUnique({
      where: { id: lobbyId },
      select: { name: true, title: true, slug: true },
    }),
  ]);
  if (!lobbyUser || !lobby) return { ok: false, error: "not_found" };

  const { issueLobbyMagicLink } = await import("@secretlobby/auth/lobby-access");
  const { sendLobbyAccessApprovedEmail } = await import("@secretlobby/email");

  const { token } = await issueLobbyMagicLink({
    lobbyId,
    email: lobbyUser.email,
    invitedByUserId: reviewerUserId,
  });

  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";
  const protocol = process.env.NODE_ENV === "production" ? "https" : "http";
  const magicLinkUrl = `${protocol}://${lobby.slug}.${baseDomain}/auth/magic/${token}`;

  try {
    await sendLobbyAccessApprovedEmail({
      to: lobbyUser.email,
      lobbyName: lobby.title || lobby.name,
      magicLinkUrl,
    });
  } catch {
    return { ok: false, error: "mail_failed" };
  }

  return { ok: true };
}

export type DenyAccessRequestResult =
  | { ok: true }
  | { ok: false; error: "not_found" };

/**
 * Deny a pending REQUEST_ACCESS row: flip it to DENIED + stamp the
 * review fields. DENIED is terminal — checkLobbyAccess never lets a
 * DENIED row in, and requestLobbyAccess refuses to silently re-request
 * on their behalf, so this doesn't send any notification to the visitor
 * (matches the "don't reveal who was allowed in" property the rest of
 * the access-request flow keeps).
 */
export async function denyAccessRequest(
  lobbyUserId: string,
  lobbyId: string,
  reviewerUserId: string,
): Promise<DenyAccessRequestResult> {
  const { count } = await prisma.lobbyUser.updateMany({
    where: { id: lobbyUserId, lobbyId, status: "REQUESTED" },
    data: {
      status: "DENIED",
      reviewedAt: new Date(),
      reviewedByUserId: reviewerUserId,
    },
  });
  if (count === 0) return { ok: false, error: "not_found" };
  return { ok: true };
}

/**
 * Parse a textarea/textbox value into a list of unique normalized emails.
 * Accepts comma, semicolon, whitespace, or newline separators — whatever
 * a user is most likely to paste.
 */
export function parseEmailList(raw: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  const tokens = raw.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
  for (const t of tokens) {
    const email = normalizeEmail(t);
    if (seen.has(email)) continue;
    seen.add(email);
    if (isValidEmailShape(email)) {
      valid.push(email);
    } else {
      invalid.push(t);
    }
  }
  return { valid, invalid };
}
