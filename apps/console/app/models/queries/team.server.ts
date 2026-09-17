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
