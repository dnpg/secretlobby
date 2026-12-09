// Per-lobby authorization.
// -----------------------------------------------------------------------------
// Two role systems meet here, and the precedence between them is the whole
// point of this module:
//
//   1. AccountUser.role (UserRole: OWNER / ADMIN / EDITOR / VIEWER) — account
//      wide. OWNER and ADMIN have full control of every lobby the account owns;
//      that is what "owning the account" means, and no per-lobby setting can
//      take it away.
//   2. LobbyTeamMember — per lobby. `isOwner` grants full control of that one
//      lobby (a co-owner). Otherwise the five booleans on the member's TeamRole
//      decide, and nothing else is permitted.
//
// A user with no AccountUser row and no LobbyTeamMember row gets nothing, even
// if the lobby id is valid — that is the cross-account case.
//
// Everything resolves from the database, never from the session's cached
// `currentAccountRole`: a user can belong to several accounts (a team invite
// adds them to the inviting account), so the session's "current" account is not
// necessarily the lobby's account, and a stale cookie must never grant access.
//
// Every /lobby/* loader AND action must call one of these. React Router does
// not run a parent layout's loader for a child route's action, so a check in
// `_layout.lobby.tsx` protects no action anywhere.

import { prisma } from "@secretlobby/db";
import { getSession, type SessionData } from "./session.server.js";

// This package has no react-router dependency; the rest of session.server.ts
// throws raw 302 Responses for the same reason, and React Router treats a
// thrown Response exactly as it treats redirect().
function redirect(to: string) {
  return new Response(null, { status: 302, headers: { Location: to } });
}

export interface LobbyPermissions {
  /** Read the lobby at all. False means the lobby should 404 for this user. */
  canViewLobby: boolean;
  canEditDesign: boolean;
  canEditSettings: boolean;
  canManageTeam: boolean;
  canManageContent: boolean;
  /** Full control of this lobby: account OWNER/ADMIN, or a lobby co-owner. */
  isOwner: boolean;
  /** OWNER/ADMIN on the account that holds the lobby. Outranks co-owners. */
  isAccountAdmin: boolean;
  /** Only an account OWNER may transfer a lobby away or delete it. */
  isAccountOwner: boolean;
}

export type LobbyPermissionName = Exclude<
  keyof LobbyPermissions,
  "isOwner" | "isAccountAdmin" | "isAccountOwner"
>;

const NONE: LobbyPermissions = {
  canViewLobby: false,
  canEditDesign: false,
  canEditSettings: false,
  canManageTeam: false,
  canManageContent: false,
  isOwner: false,
  isAccountAdmin: false,
  isAccountOwner: false,
};

const ALL: Omit<LobbyPermissions, "isAccountAdmin" | "isAccountOwner"> = {
  canViewLobby: true,
  canEditDesign: true,
  canEditSettings: true,
  canManageTeam: true,
  canManageContent: true,
  isOwner: true,
};

export interface ResolvedLobbyContext {
  lobby: { id: string; accountId: string; name: string; slug: string } | null;
  permissions: LobbyPermissions;
}

/**
 * Work out what `session.userId` may do with `lobbyId`.
 *
 * Returns the lobby alongside the permissions so callers do not have to fetch
 * it again; `lobby` is null when the id does not exist.
 */
export async function resolveLobbyPermissions(
  session: SessionData,
  lobbyId: string,
): Promise<ResolvedLobbyContext> {
  const userId = session.userId;
  if (!userId || !lobbyId) return { lobby: null, permissions: NONE };

  const lobby = await prisma.lobby.findUnique({
    where: { id: lobbyId },
    select: { id: true, accountId: true, name: true, slug: true },
  });
  if (!lobby) return { lobby: null, permissions: NONE };

  const [membership, teamMember] = await Promise.all([
    prisma.accountUser.findUnique({
      where: { accountId_userId: { accountId: lobby.accountId, userId } },
      select: { role: true },
    }),
    prisma.lobbyTeamMember.findUnique({
      where: { lobbyId_userId: { lobbyId, userId } },
      select: { isOwner: true, role: true },
    }),
  ]);

  const isAccountOwner = membership?.role === "OWNER";
  const isAccountAdmin = isAccountOwner || membership?.role === "ADMIN";

  if (isAccountAdmin) {
    return {
      lobby,
      permissions: { ...ALL, isAccountAdmin: true, isAccountOwner },
    };
  }

  if (teamMember?.isOwner) {
    return {
      lobby,
      permissions: { ...ALL, isAccountAdmin: false, isAccountOwner: false },
    };
  }

  if (teamMember?.role) {
    const r = teamMember.role;
    return {
      lobby,
      permissions: {
        // A member who can do anything at all can necessarily see the lobby;
        // otherwise a role with only canEditDesign would be unusable.
        canViewLobby:
          r.canViewLobby ||
          r.canEditDesign ||
          r.canEditSettings ||
          r.canManageTeam ||
          r.canManageContent,
        canEditDesign: r.canEditDesign,
        canEditSettings: r.canEditSettings,
        canManageTeam: r.canManageTeam,
        canManageContent: r.canManageContent,
        isOwner: false,
        isAccountAdmin: false,
        isAccountOwner: false,
      },
    };
  }

  // An account EDITOR/VIEWER with no team membership for this lobby. EDITOR
  // keeps the pre-team-roles behaviour of being able to work on content;
  // VIEWER may look and nothing more.
  if (membership?.role === "EDITOR") {
    return {
      lobby,
      permissions: {
        canViewLobby: true,
        canEditDesign: true,
        canEditSettings: false,
        canManageTeam: false,
        canManageContent: true,
        isOwner: false,
        isAccountAdmin: false,
        isAccountOwner: false,
      },
    };
  }

  if (membership?.role === "VIEWER") {
    return {
      lobby,
      permissions: { ...NONE, canViewLobby: true },
    };
  }

  return { lobby, permissions: NONE };
}

export interface RequireLobbyResult extends ResolvedLobbyContext {
  session: SessionData;
  lobby: NonNullable<ResolvedLobbyContext["lobby"]>;
}

/**
 * Guard for a loader or action. Throws a redirect when the user may not do
 * `permission` on `lobbyId` — including when the lobby belongs to somebody
 * else, which is deliberately indistinguishable from "does not exist".
 */
export async function requireLobbyPermission(
  request: Request,
  lobbyId: string | undefined,
  permission: LobbyPermissionName = "canViewLobby",
  redirectTo = "/lobbies",
): Promise<RequireLobbyResult> {
  const { session } = await getSession(request);

  if (!session.userId) throw redirect("/login");
  if (!lobbyId) throw redirect(redirectTo);

  const { lobby, permissions } = await resolveLobbyPermissions(session, lobbyId);

  if (!lobby || !permissions[permission]) {
    throw redirect(redirectTo);
  }

  return { session, lobby, permissions };
}

/**
 * The lobbies this user may see in the switcher and on /lobbies: everything in
 * the accounts where they are OWNER/ADMIN/EDITOR/VIEWER, plus any individual
 * lobby they were added to as a team member.
 */
export async function listVisibleLobbyIds(
  session: SessionData,
  accountId?: string,
): Promise<{ accountIds: string[]; extraLobbyIds: string[] }> {
  const userId = session.userId;
  if (!userId) return { accountIds: [], extraLobbyIds: [] };

  const [memberships, teamMemberships] = await Promise.all([
    prisma.accountUser.findMany({
      where: { userId, ...(accountId ? { accountId } : {}) },
      select: { accountId: true },
    }),
    prisma.lobbyTeamMember.findMany({
      where: { userId },
      select: { lobbyId: true, lobby: { select: { accountId: true } } },
    }),
  ]);

  const accountIds = memberships.map((m) => m.accountId);
  const accountSet = new Set(accountIds);

  // Only lobbies outside an account they already belong to need listing
  // separately; the rest are covered by the account filter.
  const extraLobbyIds = teamMemberships
    .filter((t) => !accountSet.has(t.lobby.accountId))
    .map((t) => t.lobbyId);

  return { accountIds, extraLobbyIds };
}
