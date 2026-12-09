import { randomBytes } from "node:crypto";
import { prisma, Prisma } from "@secretlobby/db";
import { normalizeEmail } from "@secretlobby/auth/lobby-access";
import { enforceAccountLimit } from "@secretlobby/payments/billing";

// Same 7-day window as the team invite flow.
const TRANSFER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type RequestTransferResult =
  | {
      ok: true;
      transferId: string;
      token: string;
      expiresAt: Date;
      toEmail: string;
    }
  | { ok: false; error: "already_pending" | "invalid_email" };

/**
 * Start a lobby transfer. Only one PENDING transfer per lobby at a time —
 * the caller must cancel the existing one first, so an owner can't fire
 * off two conflicting transfers.
 */
export async function requestLobbyTransfer({
  lobbyId,
  fromAccountId,
  toEmail,
  requestedById,
}: {
  lobbyId: string;
  fromAccountId: string;
  toEmail: string;
  requestedById: string;
}): Promise<RequestTransferResult> {
  const normalized = normalizeEmail(toEmail);
  if (!normalized || !normalized.includes("@")) {
    return { ok: false, error: "invalid_email" };
  }

  const existing = await prisma.lobbyTransfer.findFirst({
    where: { lobbyId, status: "PENDING" },
    select: { id: true },
  });
  if (existing) {
    return { ok: false, error: "already_pending" };
  }

  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + TRANSFER_TTL_MS);

  const transfer = await prisma.lobbyTransfer.create({
    data: {
      lobbyId,
      fromAccountId,
      toEmail: normalized,
      token,
      status: "PENDING",
      expiresAt,
      requestedById,
    },
  });

  return { ok: true, transferId: transfer.id, token: transfer.token, expiresAt: transfer.expiresAt, toEmail: normalized };
}

export type TransferMutationResult = { ok: true } | { ok: false; error: "not_found" };

/** Cancel a pending transfer (the sending side changed their mind). */
export async function cancelLobbyTransfer(
  transferId: string,
  lobbyId: string,
): Promise<TransferMutationResult> {
  const { count } = await prisma.lobbyTransfer.updateMany({
    where: { id: transferId, lobbyId, status: "PENDING" },
    data: { status: "CANCELLED", resolvedAt: new Date() },
  });
  if (count === 0) return { ok: false, error: "not_found" };
  return { ok: true };
}

/** Decline a pending transfer (the receiving side says no). Scoped by
 * token rather than id since the decliner doesn't have console access to
 * the sending account. */
export async function declineLobbyTransferByToken(
  token: string,
): Promise<TransferMutationResult> {
  const { count } = await prisma.lobbyTransfer.updateMany({
    where: { token, status: "PENDING" },
    data: { status: "DECLINED", resolvedAt: new Date() },
  });
  if (count === 0) return { ok: false, error: "not_found" };
  return { ok: true };
}

export type AcceptTransferResult =
  | {
      ok: true;
      lobbyId: string;
      lobbyName: string;
      fromAccountId: string;
      toAccountId: string;
      toAccountName: string;
      requestedByEmail: string | null;
    }
  | {
      ok: false;
      error: "not_found" | "not_pending" | "expired" | "not_owner" | "limit_reached";
      message?: string;
    };

/**
 * Accept a lobby transfer into `targetAccountId`. Everything below happens
 * in one transaction:
 *
 *   1. Re-validate the transfer (PENDING, not expired) — belt-and-suspenders
 *      against a stale page reload racing a cancel/decline.
 *   2. Confirm the accepting user is OWNER on targetAccountId (callers
 *      should have already filtered the picker to owned accounts, but the
 *      form post is untrusted).
 *   3. enforceAccountLimit({ accountId: targetAccountId, kind: "lobbies" })
 *      — refuse if the destination account is already at its plan's lobby
 *      cap. This is the plan-gating check the task calls out; it runs
 *      first, before any row changes.
 *   4. Move Lobby.accountId to targetAccountId and fix up default-lobby
 *      markers on both sides: the lobby becomes the destination's default
 *      only if it has none; if it was the source's default, another source
 *      lobby is promoted (or defaultLobbyId is cleared when none remain).
 *   5. Move the lobby's Domain rows (Domain.accountId) to targetAccountId
 *      — domains are account-scoped and must follow the lobby.
 *   6. Delete the lobby's LobbyTeamMember and LobbyTeamInvite rows. Both
 *      are account-scoped concepts (TeamRole belongs to the *old*
 *      account) — leaving them would let the old account's team keep
 *      editing a lobby they no longer own, and dangling roleId FKs would
 *      point at a TeamRole the new account can't see.
 *   7. Mark the transfer ACCEPTED with toAccountId/resolvedAt.
 *   8. Write an AuditLog row (lobby.transferred) recording both account
 *      ids.
 *
 * NOTE: this does NOT move R2 objects. Media keys are opaque strings like
 * "{accountId}/tracks/...", and they keep their OLD accountId prefix after
 * a transfer — moving them is a storage-layer concern out of scope here,
 * and nothing reads the accountId back out of the key path today.
 */
export async function acceptLobbyTransfer(
  token: string,
  userId: string,
  targetAccountId: string,
): Promise<AcceptTransferResult> {
  return prisma.$transaction(async (tx) => {
    const transfer = await tx.lobbyTransfer.findUnique({
      where: { token },
      include: {
        lobby: { select: { id: true, name: true, isDefault: true } },
        requestedBy: { select: { email: true } },
      },
    });
    if (!transfer) return { ok: false, error: "not_found" };
    if (transfer.status !== "PENDING") return { ok: false, error: "not_pending" };
    if (transfer.expiresAt.getTime() < Date.now()) {
      return { ok: false, error: "expired" };
    }

    const membership = await tx.accountUser.findUnique({
      where: { accountId_userId: { accountId: targetAccountId, userId } },
      select: { role: true },
    });
    if (!membership || membership.role !== "OWNER") {
      return { ok: false, error: "not_owner" };
    }

    // Advisory check (see enforceAccountLimit's own doc comment) — it reads
    // through the top-level `prisma` client rather than `tx`, so it isn't
    // part of this transaction's isolation, but that's the accepted
    // tradeoff for this helper across the codebase.
    const limit = await enforceAccountLimit({ accountId: targetAccountId, kind: "lobbies" });
    if (!limit.allowed) {
      return {
        ok: false,
        error: "limit_reached",
        message: `The destination account is at its plan limit (${limit.current}/${limit.max} lobbies). Upgrade the plan before accepting.`,
      };
    }

    const fromAccountId = transfer.fromAccountId;
    const lobbyId = transfer.lobbyId;

    // Default-lobby bookkeeping. Moving the row alone left `isDefault = true`
    // and the old account's `defaultLobbyId` pointing at it: the new account
    // ended up with two defaults (arbitrary pick everywhere that resolves "the
    // default lobby") and the old account pointed at a lobby it no longer
    // owns. Both sides are fixed up here, inside the same transaction.
    //
    // Transferring an account's only (or default) lobby is deliberately NOT
    // blocked: handing a finished lobby to a client is the agency use case
    // transfers exist for. The old account is simply left with another lobby
    // as its default, or no default at all if it has none left.
    const [fromAccount, targetAccount] = await Promise.all([
      tx.account.findUnique({ where: { id: fromAccountId }, select: { defaultLobbyId: true } }),
      tx.account.findUnique({ where: { id: targetAccountId }, select: { defaultLobbyId: true } }),
    ]);

    // The destination keeps its existing default, if it has one; otherwise
    // the incoming lobby becomes its default.
    const targetDefault = await tx.lobby.findFirst({
      where: { accountId: targetAccountId, isDefault: true },
      select: { id: true },
    });
    // A same-account "transfer" (owner accepting into the account it came
    // from) changes nothing, so leave the default markers exactly as they are.
    const sameAccount = fromAccountId === targetAccountId;
    const becomesTargetDefault = sameAccount
      ? transfer.lobby.isDefault
      : !targetDefault && !targetAccount?.defaultLobbyId;

    await tx.lobby.update({
      where: { id: lobbyId },
      data: { accountId: targetAccountId, isDefault: becomesTargetDefault },
    });
    if (becomesTargetDefault && !sameAccount) {
      await tx.account.update({
        where: { id: targetAccountId },
        data: { defaultLobbyId: lobbyId },
      });
    }

    // The source account loses its default if this lobby was it (by either
    // marker). Promote another of its lobbies (one already flagged default
    // if the data has one, else the oldest), or clear the pointer.
    const wasSourceDefault =
      !sameAccount &&
      (transfer.lobby.isDefault || fromAccount?.defaultLobbyId === lobbyId);
    if (wasSourceDefault) {
      const replacement = await tx.lobby.findFirst({
        where: { accountId: fromAccountId, id: { not: lobbyId } },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
        select: { id: true },
      });
      if (replacement) {
        await tx.lobby.updateMany({
          where: { accountId: fromAccountId, isDefault: true, id: { not: replacement.id } },
          data: { isDefault: false },
        });
        await tx.lobby.update({ where: { id: replacement.id }, data: { isDefault: true } });
      }
      await tx.account.update({
        where: { id: fromAccountId },
        data: { defaultLobbyId: replacement?.id ?? null },
      });
    }

    await tx.domain.updateMany({ where: { lobbyId }, data: { accountId: targetAccountId } });
    await tx.lobbyTeamMember.deleteMany({ where: { lobbyId } });
    await tx.lobbyTeamInvite.deleteMany({ where: { lobbyId } });

    await tx.lobbyTransfer.update({
      where: { id: transfer.id },
      data: { status: "ACCEPTED", toAccountId: targetAccountId, resolvedAt: new Date() },
    });

    const toAccount = await tx.account.findUnique({
      where: { id: targetAccountId },
      select: { name: true },
    });

    await tx.auditLog.create({
      data: {
        accountId: targetAccountId,
        userId,
        action: "lobby.transferred",
        entityType: "Lobby",
        entityId: lobbyId,
        oldData: { accountId: fromAccountId } as Prisma.InputJsonValue,
        newData: { accountId: targetAccountId } as Prisma.InputJsonValue,
      },
    });

    return {
      ok: true,
      lobbyId,
      lobbyName: transfer.lobby.name,
      fromAccountId,
      toAccountId: targetAccountId,
      toAccountName: toAccount?.name ?? "",
      requestedByEmail: transfer.requestedBy?.email ?? null,
    };
  });
}
