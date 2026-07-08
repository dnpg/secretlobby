/**
 * Re-slug every Lobby based on its Account's slug.
 *
 * Rules (confirmed):
 *   - The account's MAIN lobby gets the bare account slug.
 *       · main = the lobby with isDefault=true
 *       · if the account has exactly ONE lobby, that lobby is treated as main
 *         even if isDefault is false
 *   - Every OTHER lobby gets:  `${account.slug}-${suffix}`
 *       · suffix is derived from the lobby's CURRENT slug
 *       · if the current slug already starts with `${account.slug}-`, the
 *         prefix is stripped first so re-runs stay idempotent (no growing
 *         `acme-acme-...` chains)
 *       · if the current slug equals the account slug exactly, the suffix
 *         falls back to a slugified lobby name (it can't keep the bare slug —
 *         that belongs to the main lobby)
 *   - Lobby.slug is globally unique, so collisions among the computed targets
 *     are resolved deterministically with a numeric suffix (`-2`, `-3`, ...).
 *
 * Safety:
 *   - DRY-RUN by default: prints the planned `from → to` changes and exits
 *     without writing. Pass `--apply` to actually persist.
 *   - Writes happen inside a single transaction using a two-phase rename
 *     (everything that changes is first moved to a temporary unique slug,
 *     then to its final value) so transient UNIQUE violations can't occur.
 *
 * Run:
 *   pnpm db:update-lobby-slugs            # dry-run (preview only)
 *   pnpm db:update-lobby-slugs -- --apply # persist changes
 *
 * (Env is loaded from the repo root .env by the package script.)
 */

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "../src/generated/client/client.js";
import pg from "pg";

const { Pool } = pg;

const APPLY = process.argv.includes("--apply");

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("❌ DATABASE_URL is not set");
  process.exit(1);
}

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

/** Lowercase, strip accents, keep [a-z0-9-], collapse/trim dashes. */
function slugify(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // drop diacritics (combining marks)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

type LobbyRow = {
  id: string;
  slug: string;
  name: string;
  isDefault: boolean;
  createdAt: Date;
};

/** Derive the suffix for a non-main lobby (the part after `account.slug-`). */
function deriveSuffix(lobby: LobbyRow, accountSlug: string): string {
  let base = lobby.slug;
  if (base === accountSlug) {
    base = slugify(lobby.name) || "lobby";
  } else if (base.startsWith(`${accountSlug}-`)) {
    base = base.slice(accountSlug.length + 1);
  }
  base = slugify(base) || slugify(lobby.name) || "lobby";
  return base;
}

async function main() {
  console.log(
    APPLY
      ? "🚀 APPLY mode — changes will be written to the database.\n"
      : "🔍 DRY-RUN — no changes will be written. Pass --apply to persist.\n",
  );

  const accounts = await prisma.account.findMany({
    select: {
      id: true,
      slug: true,
      name: true,
      lobbies: {
        select: {
          id: true,
          slug: true,
          name: true,
          isDefault: true,
          createdAt: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { slug: "asc" },
  });

  // Plan: lobbyId -> desired slug. Built across ALL accounts so we can dedupe
  // the whole universe of target slugs before touching the DB.
  type Plan = {
    lobbyId: string;
    accountSlug: string;
    from: string;
    to: string;
    isMain: boolean;
    lobbyName: string;
  };
  const plans: Plan[] = [];
  const warnings: string[] = [];

  for (const account of accounts) {
    const lobbies = account.lobbies;
    if (lobbies.length === 0) continue;

    if (!account.slug) {
      warnings.push(
        `Account ${account.id} ("${account.name}") has no slug — skipped its ${lobbies.length} lobby(ies).`,
      );
      continue;
    }

    // Determine the main lobby.
    let main: LobbyRow | undefined;
    if (lobbies.length === 1) {
      main = lobbies[0];
    } else {
      const defaults: LobbyRow[] = lobbies.filter(
        (l: LobbyRow) => l.isDefault,
      );
      if (defaults.length === 1) {
        main = defaults[0];
      } else if (defaults.length === 0) {
        warnings.push(
          `Account "${account.slug}" has ${lobbies.length} lobbies but NONE is isDefault — no lobby will take the bare account slug; all get a suffix.`,
        );
      } else {
        // Multiple defaults (data bug): pick the oldest, warn.
        main = defaults[0];
        warnings.push(
          `Account "${account.slug}" has ${defaults.length} isDefault lobbies — using the oldest ("${main.name}") as main.`,
        );
      }
    }

    for (const lobby of lobbies) {
      const isMain = main?.id === lobby.id;
      const to = isMain
        ? account.slug
        : `${account.slug}-${deriveSuffix(lobby, account.slug)}`;
      plans.push({
        lobbyId: lobby.id,
        accountSlug: account.slug,
        from: lobby.slug,
        to,
        isMain,
        lobbyName: lobby.name,
      });
    }
  }

  // Deduplicate target slugs deterministically: main lobbies win the bare slug;
  // ties broken by current slug then lobbyId so re-runs are stable.
  plans.sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
    if (a.from !== b.from) return a.from < b.from ? -1 : 1;
    return a.lobbyId < b.lobbyId ? -1 : 1;
  });

  const taken = new Set<string>();
  for (const plan of plans) {
    let candidate = plan.to;
    let n = 2;
    while (taken.has(candidate)) {
      candidate = `${plan.to}-${n}`;
      n++;
    }
    if (candidate !== plan.to) {
      warnings.push(
        `Slug collision on "${plan.to}" — lobby "${plan.lobbyName}" (${plan.lobbyId}) reassigned to "${candidate}".`,
      );
      plan.to = candidate;
    }
    taken.add(candidate);
  }

  const changes = plans.filter((p) => p.from !== p.to);

  // Report
  console.log(`Accounts scanned : ${accounts.length}`);
  console.log(`Lobbies planned  : ${plans.length}`);
  console.log(`Lobbies changing : ${changes.length}\n`);

  if (changes.length > 0) {
    const pad = Math.min(
      48,
      Math.max(...changes.map((c) => c.from.length)) + 1,
    );
    for (const c of changes) {
      console.log(
        `  ${c.isMain ? "★" : " "} ${c.from.padEnd(pad)} → ${c.to}`,
      );
    }
    console.log("");
  } else {
    console.log("Nothing to change — all slugs already match the rules.\n");
  }

  if (warnings.length > 0) {
    console.log("⚠️  Warnings:");
    for (const w of warnings) console.log(`   - ${w}`);
    console.log("");
  }

  if (!APPLY) {
    console.log("🔍 DRY-RUN complete. Re-run with --apply to persist.");
    return;
  }

  if (changes.length === 0) return;

  // Two-phase rename inside a transaction to dodge transient UNIQUE conflicts.
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    // Phase 1: park every changing lobby at a temp, collision-free slug.
    for (const c of changes) {
      await tx.lobby.update({
        where: { id: c.lobbyId },
        data: { slug: `__migrate_${c.lobbyId}` },
      });
    }
    // Phase 2: assign final slugs.
    for (const c of changes) {
      await tx.lobby.update({
        where: { id: c.lobbyId },
        data: { slug: c.to },
      });
    }
  });

  console.log(`✅ Applied ${changes.length} slug change(s).`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
