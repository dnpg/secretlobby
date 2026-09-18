import { prisma } from "@secretlobby/db";

// Both queries below deliberately omit `token`: it's a bearer secret for
// the accept link and has no reason to reach the browser outside the
// email it was sent in.

/** The most recent pending transfer for a lobby, if any. A lobby can only
 * have one PENDING transfer at a time — see requestLobbyTransfer. */
export async function getPendingLobbyTransfer(lobbyId: string) {
  return prisma.lobbyTransfer.findFirst({
    where: { lobbyId, status: "PENDING" },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      toEmail: true,
      status: true,
      expiresAt: true,
      createdAt: true,
    },
  });
}

/** Recent transfer history for a lobby (resolved + pending), newest first. */
export async function getLobbyTransferHistory(lobbyId: string) {
  return prisma.lobbyTransfer.findMany({
    where: { lobbyId },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      toEmail: true,
      status: true,
      expiresAt: true,
      createdAt: true,
      resolvedAt: true,
    },
  });
}

/** Look up a transfer by its accept token, with the lobby + requester for
 * display on the public accept page. */
export async function getLobbyTransferByToken(token: string) {
  return prisma.lobbyTransfer.findUnique({
    where: { token },
    include: {
      lobby: { select: { id: true, name: true, title: true } },
      fromAccount: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, email: true, name: true } },
    },
  });
}

/** Accounts where `userId` is OWNER — the only accounts they may accept a
 * lobby transfer into. */
export async function listOwnedAccounts(userId: string) {
  const memberships = await prisma.accountUser.findMany({
    where: { userId, role: "OWNER" },
    select: { account: { select: { id: true, name: true, slug: true } } },
  });
  return memberships.map((m) => m.account);
}
