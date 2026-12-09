import { randomBytes } from "node:crypto";
import { prisma } from "@secretlobby/db";
import { normalizeEmail } from "@secretlobby/auth/lobby-access";

// 7-day TTL matches LOBBY_MAGIC_LINK_TTL_MS's precedent in
// packages/auth/src/lobby-access.server.ts.
const TEAM_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Resend cooldown — matches the 5-minute window _layout.lobby.invitations.tsx
// uses for its magic-link resend button.
const RESEND_COOLDOWN_MS = 5 * 60 * 1000;

export interface TeamRoleData {
  name: string;
  canViewLobby: boolean;
  canEditDesign: boolean;
  canEditSettings: boolean;
  canManageTeam: boolean;
  canManageContent: boolean;
}

export type TeamRoleResult =
  | { ok: true; id: string }
  | { ok: false; error: "duplicate_name" | "not_found" | "has_members" };

export async function createTeamRole(
  accountId: string,
  data: TeamRoleData,
): Promise<TeamRoleResult> {
  const existing = await prisma.teamRole.findUnique({
    where: { accountId_name: { accountId, name: data.name } },
  });
  if (existing) {
    return { ok: false, error: "duplicate_name" };
  }

  const role = await prisma.teamRole.create({
    data: { accountId, ...data },
  });
  return { ok: true, id: role.id };
}

export async function updateTeamRole(
  roleId: string,
  accountId: string,
  data: TeamRoleData,
): Promise<TeamRoleResult> {
  const role = await prisma.teamRole.findFirst({
    where: { id: roleId, accountId },
  });
  if (!role) {
    return { ok: false, error: "not_found" };
  }

  const duplicate = await prisma.teamRole.findFirst({
    where: { accountId, name: data.name, id: { not: roleId } },
  });
  if (duplicate) {
    return { ok: false, error: "duplicate_name" };
  }

  await prisma.teamRole.update({
    where: { id: roleId },
    data,
  });
  return { ok: true, id: roleId };
}

export async function deleteTeamRole(
  roleId: string,
  accountId: string,
): Promise<TeamRoleResult> {
  const role = await prisma.teamRole.findFirst({
    where: { id: roleId, accountId },
    include: { _count: { select: { members: true } } },
  });
  if (!role) {
    return { ok: false, error: "not_found" };
  }
  if (role._count.members > 0) {
    return { ok: false, error: "has_members" };
  }

  await prisma.teamRole.delete({ where: { id: roleId } });
  return { ok: true, id: roleId };
}

export interface InviteTeamMemberInput {
  lobbyId: string;
  accountId: string;
  email: string;
  roleId: string;
  isOwner: boolean;
  invitedById: string;
}

export type InviteTeamMemberResult =
  | { ok: true; kind: "added"; memberId: string }
  | {
      ok: true;
      kind: "invited";
      inviteId: string;
      token: string;
      email: string;
      roleName: string;
      expiresAt: Date;
    }
  | { ok: false; error: "already_member" | "role_not_found" };

/**
 * Add someone to a lobby's team. Two paths:
 *
 *   - They already have a User row AND an AccountUser row on this account
 *     (i.e. they're already part of the account in some capacity): add the
 *     LobbyTeamMember directly, same as the old addTeamMember behaviour.
 *   - Otherwise (no User at all, or a User who has never joined this
 *     account): create/refresh a LobbyTeamInvite and let the caller send
 *     the invite email. This is the gap the old addTeamMember left open —
 *     it hard-failed with "user_not_found" for anyone without an account.
 *
 * Re-inviting the same (lobbyId, email) refreshes the token rather than
 * erroring, via the @@unique([lobbyId, email]) upsert.
 */
export async function inviteTeamMember({
  lobbyId,
  accountId,
  email,
  roleId,
  isOwner,
  invitedById,
}: InviteTeamMemberInput): Promise<InviteTeamMemberResult> {
  const normalized = normalizeEmail(email);

  const role = await prisma.teamRole.findFirst({
    where: { id: roleId, accountId },
    select: { id: true, name: true },
  });
  if (!role) {
    return { ok: false, error: "role_not_found" };
  }

  const user = await prisma.user.findUnique({
    where: { email: normalized },
    select: { id: true },
  });

  if (user) {
    const accountMembership = await prisma.accountUser.findUnique({
      where: { accountId_userId: { accountId, userId: user.id } },
      select: { id: true },
    });

    if (accountMembership) {
      const existing = await prisma.lobbyTeamMember.findUnique({
        where: { lobbyId_userId: { lobbyId, userId: user.id } },
      });
      if (existing) {
        return { ok: false, error: "already_member" };
      }

      const member = await prisma.lobbyTeamMember.create({
        data: { lobbyId, userId: user.id, roleId, isOwner, addedById: invitedById },
      });
      return { ok: true, kind: "added", memberId: member.id };
    }
  }

  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + TEAM_INVITE_TTL_MS);

  const invite = await prisma.lobbyTeamInvite.upsert({
    where: { lobbyId_email: { lobbyId, email: normalized } },
    create: {
      lobbyId,
      accountId,
      email: normalized,
      roleId,
      isOwner,
      token,
      status: "PENDING",
      expiresAt,
      invitedById,
    },
    update: {
      roleId,
      isOwner,
      token,
      status: "PENDING",
      expiresAt,
      invitedById,
      acceptedAt: null,
    },
  });

  return {
    ok: true,
    kind: "invited",
    inviteId: invite.id,
    token: invite.token,
    email: invite.email,
    roleName: role.name,
    expiresAt: invite.expiresAt,
  };
}

export type InviteMutationResult =
  | { ok: true; token: string; email: string; roleId: string | null; roleName: string | null; isOwner: boolean; expiresAt: Date }
  | { ok: false; error: "not_found" | "cooldown" };

/** Revoke a pending invite. No-op-safe: already-resolved invites just 404. */
export async function revokeTeamInvite(
  inviteId: string,
  lobbyId: string,
): Promise<{ ok: true } | { ok: false; error: "not_found" }> {
  const { count } = await prisma.lobbyTeamInvite.updateMany({
    where: { id: inviteId, lobbyId, status: "PENDING" },
    data: { status: "REVOKED" },
  });
  if (count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}

/**
 * Re-send a pending invite: stamps a fresh token + expiry so a stale/lost
 * email can't be replayed once a new one goes out. Cooldown uses the row's
 * updatedAt as the "last sent" timestamp (bumped by both create and this
 * update), same 5-minute window as the lobby-invitations resend button.
 */
export async function resendTeamInvite(
  inviteId: string,
  lobbyId: string,
): Promise<InviteMutationResult> {
  const invite = await prisma.lobbyTeamInvite.findFirst({
    where: { id: inviteId, lobbyId },
    include: { role: { select: { name: true } } },
  });
  if (!invite || invite.status !== "PENDING") {
    return { ok: false, error: "not_found" };
  }

  const cooldownEnd = invite.updatedAt.getTime() + RESEND_COOLDOWN_MS;
  if (cooldownEnd > Date.now()) {
    return { ok: false, error: "cooldown" };
  }

  const roleName = invite.role?.name ?? null;
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + TEAM_INVITE_TTL_MS);
  const updated = await prisma.lobbyTeamInvite.update({
    where: { id: inviteId },
    data: { token, expiresAt },
  });

  return {
    ok: true,
    token: updated.token,
    email: updated.email,
    roleId: updated.roleId,
    roleName,
    isOwner: updated.isOwner,
    expiresAt: updated.expiresAt,
  };
}

/**
 * Promote/demote a lobby co-owner. Caller (the route) must already have
 * confirmed the acting user has permissions.isOwner — this function trusts
 * its caller and only scopes by lobbyId.
 */
export async function setTeamMemberOwner(
  memberId: string,
  lobbyId: string,
  isOwner: boolean,
): Promise<{ ok: true } | { ok: false; error: "not_found" }> {
  const { count } = await prisma.lobbyTeamMember.updateMany({
    where: { id: memberId, lobbyId },
    data: { isOwner },
  });
  if (count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}

export type MemberMutationResult =
  | { ok: true }
  | { ok: false; error: "not_found" | "role_not_found" };

export async function updateTeamMemberRole(
  memberId: string,
  roleId: string,
  lobbyId: string,
  accountId: string,
): Promise<MemberMutationResult> {
  const role = await prisma.teamRole.findFirst({
    where: { id: roleId, accountId },
    select: { id: true },
  });
  if (!role) {
    return { ok: false, error: "role_not_found" };
  }

  const { count } = await prisma.lobbyTeamMember.updateMany({
    where: { id: memberId, lobbyId },
    data: { roleId },
  });
  if (count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}

export async function removeTeamMember(
  memberId: string,
  lobbyId: string,
): Promise<MemberMutationResult> {
  const { count } = await prisma.lobbyTeamMember.deleteMany({
    where: { id: memberId, lobbyId },
  });
  if (count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}
