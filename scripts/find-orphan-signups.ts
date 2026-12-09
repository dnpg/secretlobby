/**
 * READ-ONLY report: find rows orphaned by the old console signup bug.
 *
 * Background: console signup used to create the user, the account, the
 * AccountUser membership and the default lobby in separate calls, and every
 * default lobby got the slug "main". `Lobby.slug` is globally unique, so every
 * signup after the first failed at the lobby insert, leaving behind:
 *
 *   (a) Users with no AccountUser membership (failure before the membership
 *       insert). Staff users and lobby team members can legitimately have no
 *       membership, so they are listed separately.
 *   (b) Accounts with no lobbies and/or a null (or dangling) defaultLobbyId —
 *       the main symptom of the "main" slug collision.
 *
 * This script only reads. All queries run inside a `READ ONLY` transaction so
 * Postgres rejects any write. It does not delete or repair anything.
 *
 * Run with: npx tsx scripts/find-orphan-signups.ts
 * (Uses DATABASE_URL from the repo-root .env, like packages/db/src/client.ts.)
 * Add --json for machine-readable output.
 */

import { prisma, disconnectDb } from "../packages/db/src/client.js";

const asJson = process.argv.includes("--json");

function fmtDate(d: Date | null | undefined): string {
  return d ? d.toISOString() : "-";
}

async function findOrphans() {
  return prisma.$transaction(async (tx) => {
    // Must be the first statement of the transaction.
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");

    // (a) Users with no AccountUser rows.
    const usersWithoutAccount = await tx.user.findMany({
      where: { accounts: { none: {} } },
      select: {
        id: true,
        email: true,
        name: true,
        emailVerified: true,
        createdAt: true,
        lastLoginAt: true,
        staff: { select: { role: true } },
        _count: { select: { teamMemberships: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    // (b) Accounts with no lobbies or no defaultLobbyId.
    const accounts = await tx.account.findMany({
      where: {
        OR: [{ lobbies: { none: {} } }, { defaultLobbyId: null }],
      },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        subscriptionTier: true,
        defaultLobbyId: true,
        createdAt: true,
        lobbies: { select: { id: true, slug: true, isDefault: true } },
        users: {
          select: {
            role: true,
            user: { select: { id: true, email: true, createdAt: true } },
          },
        },
        _count: { select: { subscriptions: true, media: true, domains: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    // (b') Accounts whose defaultLobbyId points at a lobby that no longer
    // exists or belongs to another account.
    const withDefault = await tx.account.findMany({
      where: { defaultLobbyId: { not: null } },
      select: {
        id: true,
        name: true,
        slug: true,
        defaultLobbyId: true,
        createdAt: true,
        lobbies: { select: { id: true } },
      },
    });
    const danglingDefault = withDefault.filter(
      (a) => !a.lobbies.some((l) => l.id === a.defaultLobbyId),
    );

    return { usersWithoutAccount, accounts, danglingDefault };
  });
}

async function main() {
  const { usersWithoutAccount, accounts, danglingDefault } = await findOrphans();

  const plainOrphanUsers = usersWithoutAccount.filter(
    (u) => !u.staff && u._count.teamMemberships === 0,
  );
  const explainedUsers = usersWithoutAccount.filter(
    (u) => u.staff || u._count.teamMemberships > 0,
  );
  const accountsNoLobbies = accounts.filter((a) => a.lobbies.length === 0);
  const accountsLobbiesNoDefault = accounts.filter(
    (a) => a.lobbies.length > 0 && a.defaultLobbyId === null,
  );

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          usersWithoutAccount: plainOrphanUsers,
          usersWithoutAccountExplained: explainedUsers,
          accountsWithoutLobbies: accountsNoLobbies,
          accountsWithLobbiesButNoDefault: accountsLobbiesNoDefault,
          accountsWithDanglingDefaultLobby: danglingDefault,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log("Orphan signup report (read-only)\n");

  console.log(`(a) Users with no account membership: ${plainOrphanUsers.length}`);
  for (const u of plainOrphanUsers) {
    console.log(
      `  - user ${u.id}  ${u.email}  created ${fmtDate(u.createdAt)}  ` +
        `verified=${u.emailVerified}  lastLogin ${fmtDate(u.lastLoginAt)}`,
    );
  }

  console.log(
    `\n    (not counted: ${explainedUsers.length} membership-less users that are staff or lobby team members)`,
  );
  for (const u of explainedUsers) {
    const why = [
      u.staff ? `staff:${u.staff.role}` : null,
      u._count.teamMemberships ? `teamMemberships:${u._count.teamMemberships}` : null,
    ]
      .filter(Boolean)
      .join(", ");
    console.log(`  - user ${u.id}  ${u.email}  created ${fmtDate(u.createdAt)}  [${why}]`);
  }

  const printAccount = (a: (typeof accounts)[number]) => {
    const members = a.users.length
      ? a.users.map((m) => `${m.user.email} (${m.role}, user ${m.user.id})`).join("; ")
      : "NO MEMBERS";
    console.log(
      `  - account ${a.id}  slug=${a.slug}  "${a.name}"  created ${fmtDate(a.createdAt)}  ` +
        `status=${a.status} tier=${a.subscriptionTier}`,
    );
    console.log(
      `      lobbies=${a.lobbies.length} defaultLobbyId=${a.defaultLobbyId ?? "null"}  ` +
        `subs=${a._count.subscriptions} media=${a._count.media} domains=${a._count.domains}`,
    );
    console.log(`      members: ${members}`);
  };

  console.log(`\n(b) Accounts with no lobbies: ${accountsNoLobbies.length}`);
  accountsNoLobbies.forEach(printAccount);

  console.log(
    `\n(b) Accounts with lobbies but null defaultLobbyId: ${accountsLobbiesNoDefault.length}`,
  );
  accountsLobbiesNoDefault.forEach(printAccount);

  console.log(
    `\n(b) Accounts whose defaultLobbyId points at a missing/foreign lobby: ${danglingDefault.length}`,
  );
  for (const a of danglingDefault) {
    console.log(
      `  - account ${a.id}  slug=${a.slug}  "${a.name}"  created ${fmtDate(a.createdAt)}  ` +
        `defaultLobbyId=${a.defaultLobbyId}`,
    );
  }

  console.log("\nSummary");
  console.log(`  users without membership:            ${plainOrphanUsers.length}`);
  console.log(`  (staff / team-member users, ignored): ${explainedUsers.length}`);
  console.log(`  accounts without lobbies:            ${accountsNoLobbies.length}`);
  console.log(`  accounts with lobbies, no default:   ${accountsLobbiesNoDefault.length}`);
  console.log(`  accounts with dangling default:      ${danglingDefault.length}`);
}

main()
  .catch((error) => {
    console.error("Failed to generate orphan report:", error);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
