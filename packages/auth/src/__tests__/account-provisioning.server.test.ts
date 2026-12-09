import { describe, it, expect, vi, beforeEach } from "vitest";

// subdomain.ts imports the Prisma singleton; stub it so no connection is made.
vi.mock("../../../db/src/client.js", () => ({ prisma: {} }));

vi.mock("@secretlobby/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@secretlobby/db")>()),
  prisma: { $transaction: vi.fn() },
}));

import {
  prisma,
  slugifyHandle,
  findAvailableSubdomain,
  RESERVED_SUBDOMAINS,
} from "@secretlobby/db";
import {
  provisionAccountWithDefaultLobby,
  runSignupTransaction,
} from "../account-provisioning.server";

function p2002(target: string) {
  return Object.assign(new Error(`Unique constraint failed on ${target}`), {
    code: "P2002",
    meta: { target: [target] },
  });
}

/**
 * Minimal in-memory stand-in for the tables signup touches, enforcing the
 * same unique constraints as the schema (User.email, Account.slug, and —
 * since 20260525130000_lobby_slug_is_subdomain — a GLOBAL Lobby.slug).
 */
function createFakeDb(seed: { lobbySlugs?: string[]; accountSlugs?: string[] } = {}) {
  const lobbies = (seed.lobbySlugs ?? []).map((slug, i) => ({ id: `seed-lobby-${i}`, slug }));
  const accounts = (seed.accountSlugs ?? []).map((slug, i) => ({ id: `seed-acct-${i}`, slug }));
  const users: { id: string; email: string }[] = [];
  let seq = 0;

  const startsWith = (rows: { slug: string }[], where: { slug: { startsWith: string } }) =>
    rows.filter((r) => r.slug.startsWith(where.slug.startsWith)).map((r) => ({ slug: r.slug }));

  const db = {
    user: {
      create: vi.fn(async ({ data }: { data: { email: string } }) => {
        if (users.some((u) => u.email === data.email)) throw p2002("email");
        const row = { id: `user-${++seq}`, ...data };
        users.push(row);
        return row;
      }),
    },
    account: {
      findMany: vi.fn(async ({ where }: { where: { slug: { startsWith: string } } }) =>
        startsWith(accounts, where),
      ),
      create: vi.fn(async ({ data }: { data: { slug: string; name: string } }) => {
        if (accounts.some((a) => a.slug === data.slug)) throw p2002("slug");
        const row = { id: `acct-${++seq}`, ...data };
        accounts.push(row);
        return row;
      }),
      update: vi.fn(async () => ({})),
    },
    accountUser: { create: vi.fn(async () => ({})) },
    lobby: {
      findMany: vi.fn(async ({ where }: { where: { slug: { startsWith: string } } }) =>
        startsWith(lobbies, where),
      ),
      create: vi.fn(async ({ data }: { data: { slug: string } }) => {
        if (lobbies.some((l) => l.slug === data.slug)) throw p2002("slug");
        const row = { id: `lobby-${++seq}`, ...data };
        lobbies.push(row);
        return row;
      }),
    },
  };
  return { db, lobbies, accounts, users };
}

type Tx = Parameters<typeof provisionAccountWithDefaultLobby>[0];

describe("slugifyHandle", () => {
  it("normalises free text into a subdomain label", () => {
    expect(slugifyHandle("The Midnight Band")).toBe("the-midnight-band");
    expect(slugifyHandle("  Café   Tacuba!! ")).toBe("cafe-tacuba");
    expect(slugifyHandle("a--b__c")).toBe("a-bc");
  });

  it("always yields a valid handle that starts with a letter", () => {
    expect(slugifyHandle("123 band")).toBe("account-123-band");
    expect(slugifyHandle("!!!")).toBe("account");
    expect(slugifyHandle("x")).toBe("account-x");
    expect(slugifyHandle("-edge-")).toBe("edge");
  });

  it("caps the length so a numeric suffix still fits a DNS label", () => {
    const slug = slugifyHandle("a".repeat(100));
    expect(slug.length).toBeLessThanOrEqual(50);
  });
});

describe("findAvailableSubdomain", () => {
  it("returns the bare slug when free", async () => {
    const { db } = createFakeDb();
    await expect(findAvailableSubdomain("Acme", db as unknown as Tx)).resolves.toBe("acme");
  });

  it("suffixes when the slug is taken by another lobby", async () => {
    const { db } = createFakeDb({ lobbySlugs: ["acme", "acme-2"] });
    await expect(findAvailableSubdomain("Acme", db as unknown as Tx)).resolves.toBe("acme-3");
  });

  it("suffixes when the slug is taken by another account (shared namespace)", async () => {
    const { db } = createFakeDb({ accountSlugs: ["acme"] });
    await expect(findAvailableSubdomain("acme", db as unknown as Tx)).resolves.toBe("acme-2");
  });

  it("never hands out a reserved subdomain", async () => {
    const { db } = createFakeDb();
    for (const reserved of ["www", "console", "admin", "api"]) {
      expect(RESERVED_SUBDOMAINS.has(reserved)).toBe(true);
      await expect(findAvailableSubdomain(reserved, db as unknown as Tx)).resolves.toBe(
        `${reserved}-2`,
      );
    }
  });
});

describe("provisionAccountWithDefaultLobby", () => {
  it("gives the account and its default lobby the same bare slug", async () => {
    const { db } = createFakeDb();
    const { account, lobby } = await provisionAccountWithDefaultLobby(db as unknown as Tx, {
      userId: "u1",
      accountName: "Acme",
    });
    expect(account.slug).toBe("acme");
    expect(lobby.slug).toBe("acme");
    expect(db.lobby.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ slug: "acme", isDefault: true, accountId: account.id }),
    });
    expect(db.account.update).toHaveBeenCalledWith({
      where: { id: account.id },
      data: { defaultLobbyId: lobby.id },
    });
  });

  // Regression: the default lobby used to be hard-coded to slug "main", so
  // every signup after the first hit the global Lobby.slug unique index.
  it("gives a second signup a distinct lobby slug (no hard-coded 'main')", async () => {
    const { db, lobbies } = createFakeDb();
    const first = await provisionAccountWithDefaultLobby(db as unknown as Tx, {
      userId: "u1",
      accountName: "Band",
    });
    const second = await provisionAccountWithDefaultLobby(db as unknown as Tx, {
      userId: "u2",
      accountName: "Other Band",
    });
    const third = await provisionAccountWithDefaultLobby(db as unknown as Tx, {
      userId: "u3",
      accountName: "Band",
    });

    expect(first.lobby.slug).toBe("band");
    expect(second.lobby.slug).toBe("other-band");
    expect(third.lobby.slug).toBe("band-2");
    expect(third.account.slug).toBe("band-2");
    expect(new Set(lobbies.map((l) => l.slug)).size).toBe(lobbies.length);
    expect(lobbies.map((l) => l.slug)).not.toContain("main");
  });

  it("avoids a slug already used by an existing non-default lobby", async () => {
    // e.g. account "acme" has a second lobby migrated to "acme-tour".
    const { db } = createFakeDb({ accountSlugs: ["acme"], lobbySlugs: ["acme", "acme-tour"] });
    const { lobby } = await provisionAccountWithDefaultLobby(db as unknown as Tx, {
      userId: "u1",
      accountName: "Acme Tour",
    });
    expect(lobby.slug).toBe("acme-tour-2");
  });

  it("does not claim a reserved subdomain", async () => {
    const { db } = createFakeDb();
    const { lobby, account } = await provisionAccountWithDefaultLobby(db as unknown as Tx, {
      userId: "u1",
      accountName: "Admin",
    });
    expect(lobby.slug).toBe("admin-2");
    expect(account.slug).toBe("admin-2");
  });
});

describe("runSignupTransaction", () => {
  beforeEach(() => {
    vi.mocked(prisma.$transaction).mockReset();
  });

  it("retries when a concurrent signup wins the slug race", async () => {
    vi.mocked(prisma.$transaction)
      .mockRejectedValueOnce(p2002("slug"))
      .mockResolvedValueOnce("ok" as never);

    await expect(runSignupTransaction(async () => "ok")).resolves.toBe("ok");
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("does not retry a duplicate email", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(p2002("email"));
    await expect(runSignupTransaction(async () => "ok")).rejects.toMatchObject({ code: "P2002" });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("gives up after maxAttempts", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(p2002("slug"));
    await expect(runSignupTransaction(async () => "ok", { maxAttempts: 3 })).rejects.toMatchObject({
      code: "P2002",
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });

  it("rolls back the user row when lobby creation fails (no orphans)", async () => {
    // Emulate interactive-transaction semantics: rows written by the callback
    // only persist if it resolves.
    const committed = createFakeDb({ lobbySlugs: [] });
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: (tx: unknown) => unknown) => {
      const scratch = createFakeDb();
      scratch.db.lobby.create.mockRejectedValue(new Error("boom"));
      const result = await fn(scratch.db);
      committed.users.push(...scratch.users);
      return result;
    }) as never);

    await expect(
      runSignupTransaction(async (tx) => {
        const user = await tx.user.create({ data: { email: "a@b.co", passwordHash: "" } });
        await provisionAccountWithDefaultLobby(tx, { userId: user.id, accountName: "A" });
        return user;
      }),
    ).rejects.toThrow("boom");
    expect(committed.users).toHaveLength(0);
  });
});
