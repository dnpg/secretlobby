// acceptLobbyTransfer must keep default-lobby markers consistent on both
// sides of a transfer: the moved lobby must not arrive as a second default in
// the destination account, and the source account must not keep pointing at
// a lobby it no longer owns.
import { beforeEach, describe, expect, it, vi } from "vitest";

type LobbyRow = { id: string; accountId: string; isDefault: boolean; createdAt: Date; name: string };
type AccountRow = { id: string; name: string; defaultLobbyId: string | null };

const db = {
  lobbies: [] as LobbyRow[],
  accounts: [] as AccountRow[],
};

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === "object" && "not" in (v as object)) {
      return row[k] !== (v as { not: unknown }).not;
    }
    return row[k] === v;
  });
}

const tx = {
  lobbyTransfer: {
    findUnique: vi.fn(async () => {
      const lobby = db.lobbies.find((l) => l.id === "lobby-moved")!;
      return {
        id: "transfer-1",
        lobbyId: lobby.id,
        fromAccountId: "acct-from",
        status: "PENDING",
        expiresAt: new Date(Date.now() + 60_000),
        lobby: { id: lobby.id, name: lobby.name, isDefault: lobby.isDefault },
        requestedBy: { email: "owner@example.com" },
      };
    }),
    update: vi.fn(async () => ({})),
  },
  accountUser: {
    findUnique: vi.fn(async () => ({ role: "OWNER" })),
  },
  account: {
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
      db.accounts.find((a) => a.id === where.id) ?? null,
    ),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<AccountRow> }) => {
      const a = db.accounts.find((x) => x.id === where.id)!;
      Object.assign(a, data);
      return a;
    }),
  },
  lobby: {
    findFirst: vi.fn(
      async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: Array<Record<string, "asc" | "desc">>;
      }) => {
        let rows = db.lobbies.filter((l) => matches(l, where));
        if (orderBy) {
          rows = [...rows].sort((a, b) => {
            for (const o of orderBy) {
              const [k, dir] = Object.entries(o)[0];
              const av = Number((a as unknown as Record<string, unknown>)[k] as never);
              const bv = Number((b as unknown as Record<string, unknown>)[k] as never);
              if (av !== bv) return dir === "asc" ? av - bv : bv - av;
            }
            return 0;
          });
        }
        return rows[0] ?? null;
      },
    ),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<LobbyRow> }) => {
      const l = db.lobbies.find((x) => x.id === where.id)!;
      Object.assign(l, data);
      return l;
    }),
    updateMany: vi.fn(
      async ({ where, data }: { where: Record<string, unknown>; data: Partial<LobbyRow> }) => {
        const rows = db.lobbies.filter((l) => matches(l, where));
        rows.forEach((l) => Object.assign(l, data));
        return { count: rows.length };
      },
    ),
  },
  domain: { updateMany: vi.fn(async () => ({ count: 0 })) },
  lobbyTeamMember: { deleteMany: vi.fn(async () => ({ count: 0 })) },
  lobbyTeamInvite: { deleteMany: vi.fn(async () => ({ count: 0 })) },
  auditLog: { create: vi.fn(async () => ({})) },
};

vi.mock("@secretlobby/db", () => ({
  prisma: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) },
  Prisma: {},
}));
vi.mock("@secretlobby/payments/billing", () => ({
  enforceAccountLimit: vi.fn(async () => ({ allowed: true, current: 0, max: 10 })),
}));
vi.mock("@secretlobby/auth/lobby-access", () => ({
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
}));

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function lobby(id: string, accountId: string, isDefault: boolean, created = 1): LobbyRow {
  return { id, accountId, isDefault, createdAt: day(created), name: id };
}

function defaultsOf(accountId: string) {
  return db.lobbies.filter((l) => l.accountId === accountId && l.isDefault).map((l) => l.id);
}

function account(id: string) {
  return db.accounts.find((a) => a.id === id)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  db.lobbies = [];
  db.accounts = [];
});

async function accept(target = "acct-to") {
  const { acceptLobbyTransfer } = await import("../lobby-transfer.server");
  return acceptLobbyTransfer("tok", "user-1", target);
}

describe("acceptLobbyTransfer default-lobby bookkeeping", () => {
  it("moved default lobby is not a second default in a destination that already has one; source promotes another lobby", async () => {
    db.lobbies = [
      lobby("lobby-moved", "acct-from", true, 1),
      lobby("lobby-from-old", "acct-from", false, 2),
      lobby("lobby-from-new", "acct-from", false, 5),
      lobby("lobby-to-default", "acct-to", true, 1),
    ];
    db.accounts = [
      { id: "acct-from", name: "From", defaultLobbyId: "lobby-moved" },
      { id: "acct-to", name: "To", defaultLobbyId: "lobby-to-default" },
    ];

    const result = await accept();
    expect(result.ok).toBe(true);

    const moved = db.lobbies.find((l) => l.id === "lobby-moved")!;
    expect(moved.accountId).toBe("acct-to");
    expect(moved.isDefault).toBe(false);
    expect(defaultsOf("acct-to")).toEqual(["lobby-to-default"]);
    expect(account("acct-to").defaultLobbyId).toBe("lobby-to-default");

    // Source: oldest remaining lobby becomes the default.
    expect(defaultsOf("acct-from")).toEqual(["lobby-from-old"]);
    expect(account("acct-from").defaultLobbyId).toBe("lobby-from-old");
  });

  it("moved lobby becomes the destination's default when it has none", async () => {
    db.lobbies = [
      lobby("lobby-moved", "acct-from", false, 1),
      lobby("lobby-from-default", "acct-from", true, 1),
      lobby("lobby-to-other", "acct-to", false, 1),
    ];
    db.accounts = [
      { id: "acct-from", name: "From", defaultLobbyId: "lobby-from-default" },
      { id: "acct-to", name: "To", defaultLobbyId: null },
    ];

    await accept();

    expect(defaultsOf("acct-to")).toEqual(["lobby-moved"]);
    expect(account("acct-to").defaultLobbyId).toBe("lobby-moved");
    // Source default untouched — the moved lobby wasn't it.
    expect(defaultsOf("acct-from")).toEqual(["lobby-from-default"]);
    expect(account("acct-from").defaultLobbyId).toBe("lobby-from-default");
  });

  it("transferring the source's only lobby is allowed and clears its defaultLobbyId", async () => {
    db.lobbies = [lobby("lobby-moved", "acct-from", true, 1)];
    db.accounts = [
      { id: "acct-from", name: "From", defaultLobbyId: "lobby-moved" },
      { id: "acct-to", name: "To", defaultLobbyId: null },
    ];

    const result = await accept();
    expect(result.ok).toBe(true);

    expect(account("acct-from").defaultLobbyId).toBeNull();
    expect(defaultsOf("acct-from")).toEqual([]);
    // Empty destination adopts it as its default.
    expect(defaultsOf("acct-to")).toEqual(["lobby-moved"]);
    expect(account("acct-to").defaultLobbyId).toBe("lobby-moved");
  });

  it("repairs a source whose defaultLobbyId points at the moved lobby even if isDefault was false", async () => {
    db.lobbies = [
      lobby("lobby-moved", "acct-from", false, 1),
      lobby("lobby-from-other", "acct-from", false, 3),
      lobby("lobby-to-default", "acct-to", true, 1),
    ];
    db.accounts = [
      { id: "acct-from", name: "From", defaultLobbyId: "lobby-moved" },
      { id: "acct-to", name: "To", defaultLobbyId: "lobby-to-default" },
    ];

    await accept();

    expect(account("acct-from").defaultLobbyId).toBe("lobby-from-other");
    expect(defaultsOf("acct-from")).toEqual(["lobby-from-other"]);
  });

  it("same-account accept leaves default markers alone", async () => {
    db.lobbies = [
      lobby("lobby-moved", "acct-from", true, 1),
      lobby("lobby-from-other", "acct-from", false, 2),
    ];
    db.accounts = [{ id: "acct-from", name: "From", defaultLobbyId: "lobby-moved" }];

    await accept("acct-from");

    expect(defaultsOf("acct-from")).toEqual(["lobby-moved"]);
    expect(account("acct-from").defaultLobbyId).toBe("lobby-moved");
  });
});
