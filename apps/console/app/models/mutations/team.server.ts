import { prisma } from "@secretlobby/db";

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

export type AddMemberResult =
  | { ok: true; id: string }
  | { ok: false; error: "user_not_found" | "already_member" | "role_not_found" };

export async function addTeamMember(
  lobbyId: string,
  accountId: string,
  email: string,
  roleId: string,
  addedById: string,
): Promise<AddMemberResult> {
  const user = await prisma.user.findUnique({
    where: { email: email.toLowerCase().trim() },
    select: { id: true },
  });
  if (!user) {
    return { ok: false, error: "user_not_found" };
  }

  const role = await prisma.teamRole.findFirst({
    where: { id: roleId, accountId },
    select: { id: true },
  });
  if (!role) {
    return { ok: false, error: "role_not_found" };
  }

  const existing = await prisma.lobbyTeamMember.findUnique({
    where: { lobbyId_userId: { lobbyId, userId: user.id } },
  });
  if (existing) {
    return { ok: false, error: "already_member" };
  }

  const member = await prisma.lobbyTeamMember.create({
    data: {
      lobbyId,
      userId: user.id,
      roleId,
      addedById,
    },
  });
  return { ok: true, id: member.id };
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
