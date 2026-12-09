import { prisma } from "@secretlobby/db";

export async function getTeamRoles(accountId: string) {
  return prisma.teamRole.findMany({
    where: { accountId },
    orderBy: { createdAt: "asc" },
    include: {
      _count: { select: { members: true } },
    },
  });
}

export async function getTeamMembers(lobbyId: string) {
  return prisma.lobbyTeamMember.findMany({
    where: { lobbyId },
    orderBy: { addedAt: "desc" },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          firstName: true,
          lastName: true,
        },
      },
      role: {
        select: {
          id: true,
          name: true,
        },
      },
      addedBy: {
        select: {
          id: true,
          email: true,
          name: true,
        },
      },
    },
  });
}

/** Pending team invites for a lobby — shown alongside members so an admin
 * can see who's been asked but hasn't joined yet. Deliberately omits the
 * accept token: that's a bearer secret and has no reason to reach the
 * browser outside the email it was sent in. */
export async function getTeamInvites(lobbyId: string) {
  return prisma.lobbyTeamInvite.findMany({
    where: { lobbyId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      email: true,
      isOwner: true,
      expiresAt: true,
      updatedAt: true,
      role: { select: { id: true, name: true } },
      invitedBy: { select: { id: true, email: true, name: true } },
    },
  });
}
