import { prisma, findAvailableSubdomain, type Prisma } from "@secretlobby/db";

/**
 * Shared by every signup path (console email/password signup, Google OAuth)
 * so a new account and its default lobby are always created the same way.
 *
 * Slug convention (see migration 20260525130000_lobby_slug_is_subdomain):
 * `Lobby.slug` is globally unique because it IS the lobby's subdomain, and an
 * account's first/default lobby is served at the bare account slug. So the
 * account and its default lobby share one slug, picked to be free in both
 * tables and not reserved.
 */

export interface ProvisionAccountInput {
  userId: string;
  /** Display name for the account; also the source of the subdomain slug. */
  accountName: string;
  /** Extra columns for the default lobby (e.g. OAuth sets `password: ""`). */
  lobby?: Pick<Prisma.LobbyUncheckedCreateInput, "password" | "isPublished">;
}

export async function provisionAccountWithDefaultLobby(
  tx: Prisma.TransactionClient,
  input: ProvisionAccountInput,
) {
  const slug = await findAvailableSubdomain(input.accountName, tx);

  const account = await tx.account.create({
    data: {
      name: input.accountName,
      slug,
      subscriptionTier: "FREE",
    },
  });

  await tx.accountUser.create({
    data: {
      userId: input.userId,
      accountId: account.id,
      role: "OWNER",
      acceptedAt: new Date(),
    },
  });

  const lobby = await tx.lobby.create({
    data: {
      accountId: account.id,
      name: "Main Lobby",
      slug,
      title: input.accountName,
      description: `Welcome to ${input.accountName}`,
      isDefault: true,
      isPublished: false,
      ...input.lobby,
    },
  });

  await tx.account.update({
    where: { id: account.id },
    data: { defaultLobbyId: lobby.id },
  });

  return { account: { ...account, defaultLobbyId: lobby.id }, lobby };
}

/** Prisma unique-constraint violation, matched by code (works across bundles). */
export function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "P2002"
  );
}

/**
 * A P2002 on the user's email is deterministic; retrying cannot help. Any other
 * unique violation during signup is a slug lost to a concurrent signup between
 * `findAvailableSubdomain` and the insert, which a fresh attempt resolves.
 */
function isRetryableSlugCollision(error: unknown): boolean {
  if (!isUniqueConstraintError(error)) return false;
  const meta = JSON.stringify((error as { meta?: unknown }).meta ?? {});
  return !meta.includes("email");
}

/**
 * Run a signup inside one interactive transaction so a failure part-way
 * (e.g. a lobby slug collision) rolls back the user/account rows instead of
 * leaving orphans that block the retry with "account already exists".
 * Retries on slug races.
 */
export async function runSignupTransaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  { maxAttempts = 3 }: { maxAttempts?: number } = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(fn);
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryableSlugCollision(error)) throw error;
    }
  }
}
