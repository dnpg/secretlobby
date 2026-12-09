// Magic-link consume + policy check must not let a REQUESTED/DENIED visitor
// in via a fresh link, and self-created rows (signed in while the lobby was
// open) must not count as approved once the lobby is INVITE_ONLY or
// REQUEST_ACCESS.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { lobbyUser } = vi.hoisted(() => ({
  lobbyUser: {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}));
vi.mock("@secretlobby/db", () => ({ prisma: { lobbyUser } }));

import {
  checkLobbyAccess,
  consumeLobbyMagicLink,
  isAdminSanctionedLobbyUser,
  peekLobbyMagicLink,
} from "../lobby-access.server";

type Status = "REQUESTED" | "PENDING" | "ACTIVE" | "DENIED";

function row(status: Status, extra: Record<string, unknown> = {}) {
  return {
    id: "lu-1",
    lobbyId: "lobby-1",
    email: "fan@example.com",
    status,
    magicLinkToken: "tok",
    magicLinkExpiresAt: new Date(Date.now() + 60_000),
    firstLoginAt: null,
    invitedAt: null,
    reviewedAt: null,
    ...extra,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  lobbyUser.updateMany.mockResolvedValue({ count: 1 });
});

describe("isAdminSanctionedLobbyUser", () => {
  const t = new Date();
  it.each([
    ["PENDING invited", { status: "PENDING", invitedAt: t, reviewedAt: null }, true],
    ["ACTIVE approved", { status: "ACTIVE", invitedAt: null, reviewedAt: t }, true],
    ["PENDING self-created", { status: "PENDING", invitedAt: null, reviewedAt: null }, false],
    ["ACTIVE self-created", { status: "ACTIVE", invitedAt: null, reviewedAt: null }, false],
    ["DENIED (reviewed)", { status: "DENIED", invitedAt: null, reviewedAt: t }, false],
    ["REQUESTED", { status: "REQUESTED", invitedAt: null, reviewedAt: null }, false],
  ] as const)("%s -> %s", (_label, r, expected) => {
    expect(isAdminSanctionedLobbyUser(r)).toBe(expected);
  });
});

describe("checkLobbyAccess gated policies", () => {
  const requestLobby = { id: "lobby-1", accessPolicy: "REQUEST_ACCESS" as const, allowedDomains: [] };
  const inviteLobby = { id: "lobby-1", accessPolicy: "INVITE_ONLY" as const, allowedDomains: [] };

  it("REQUEST_ACCESS refuses a self-created PENDING row", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("PENDING"));
    expect(await checkLobbyAccess(requestLobby, "fan@example.com")).toEqual({
      allowed: false,
      reason: "not_approved",
    });
  });

  it("REQUEST_ACCESS refuses a self-created ACTIVE row", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("ACTIVE"));
    expect((await checkLobbyAccess(requestLobby, "fan@example.com")).allowed).toBe(false);
  });

  it("REQUEST_ACCESS admits an approved row", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("PENDING", { reviewedAt: new Date() }));
    expect(await checkLobbyAccess(requestLobby, "fan@example.com")).toEqual({ allowed: true });
  });

  it("REQUEST_ACCESS refuses DENIED even though it was reviewed", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("DENIED", { reviewedAt: new Date() }));
    expect((await checkLobbyAccess(requestLobby, "fan@example.com")).allowed).toBe(false);
  });

  it("INVITE_ONLY refuses a self-created row and admits an invited one", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("ACTIVE"));
    expect((await checkLobbyAccess(inviteLobby, "fan@example.com")).allowed).toBe(false);
    lobbyUser.findUnique.mockResolvedValue(row("ACTIVE", { invitedAt: new Date() }));
    expect((await checkLobbyAccess(inviteLobby, "fan@example.com")).allowed).toBe(true);
  });
});

describe("peek/consume magic link", () => {
  it.each(["REQUESTED", "DENIED"] as const)(
    "refuses a %s row without marking it ACTIVE and kills the token",
    async (status) => {
      lobbyUser.findUnique.mockResolvedValue(row(status));
      const result = await consumeLobbyMagicLink("tok");
      expect(result).toEqual({ ok: false, reason: "not_approved" });
      // The only write is the token kill — never a status change.
      for (const call of lobbyUser.updateMany.mock.calls) {
        expect(call[0].data).not.toHaveProperty("status");
      }
      expect(lobbyUser.update).not.toHaveBeenCalled();
    },
  );

  it("peek does not consume a valid PENDING link", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("PENDING"));
    const result = await peekLobbyMagicLink("tok");
    expect(result.ok).toBe(true);
    expect(lobbyUser.updateMany).not.toHaveBeenCalled();
    expect(lobbyUser.update).not.toHaveBeenCalled();
  });

  it("consume marks PENDING ACTIVE, guarded on token + status in the write", async () => {
    lobbyUser.findUnique
      .mockResolvedValueOnce(row("PENDING"))
      .mockResolvedValueOnce(row("ACTIVE", { magicLinkToken: null }));
    const result = await consumeLobbyMagicLink("tok");
    expect(result.ok).toBe(true);
    const where = lobbyUser.updateMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      id: "lu-1",
      magicLinkToken: "tok",
      status: { in: ["PENDING", "ACTIVE"] },
    });
    expect(lobbyUser.updateMany.mock.calls[0][0].data.status).toBe("ACTIVE");
  });

  it("consume reports not_found when the row was denied/consumed concurrently", async () => {
    lobbyUser.findUnique.mockResolvedValue(row("PENDING"));
    lobbyUser.updateMany.mockResolvedValue({ count: 0 });
    expect(await consumeLobbyMagicLink("tok")).toEqual({ ok: false, reason: "not_found" });
  });

  it("expired links are reported as expired", async () => {
    lobbyUser.findUnique.mockResolvedValue(
      row("PENDING", { magicLinkExpiresAt: new Date(Date.now() - 1000) }),
    );
    expect(await consumeLobbyMagicLink("tok")).toEqual({ ok: false, reason: "expired" });
  });
});
