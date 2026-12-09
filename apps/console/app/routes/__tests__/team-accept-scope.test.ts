// team.accept.$token: accepting a single-lobby invite must NOT add an
// AccountUser row (an account VIEWER can view every lobby in the account);
// the LobbyTeamMember row alone carries the invitee's access.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  const tx = {
    accountUser: { upsert: vi.fn(), create: vi.fn() },
    lobbyTeamMember: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    lobbyTeamInvite: { update: vi.fn() },
  };
  return {
    tx,
    prisma: {
      lobbyTeamInvite: { findUnique: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    },
  };
});

vi.mock("@secretlobby/auth", () => ({
  getSession: vi.fn(async () => ({ session: { userId: "u2", userEmail: "invitee@example.com" } })),
  getCsrfToken: vi.fn(async () => "csrf"),
}));
vi.mock("@secretlobby/auth/csrf", () => ({ csrfProtect: vi.fn(async () => undefined) }));
vi.mock("@secretlobby/logger/server", () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn() }),
  formatError: (e: unknown) => e,
}));
vi.mock("@secretlobby/db", () => ({ prisma: m.prisma }));

import { action } from "../team.accept.$token";

beforeEach(() => {
  vi.clearAllMocks();
  m.prisma.lobbyTeamInvite.findUnique.mockResolvedValue({
    id: "inv1",
    token: "tok",
    email: "invitee@example.com",
    status: "PENDING",
    expiresAt: new Date(Date.now() + 60_000),
    accountId: "acc1",
    lobbyId: "lobby-1",
    roleId: "role-1",
    isOwner: false,
    invitedById: "u1",
  });
  m.tx.lobbyTeamMember.findUnique.mockResolvedValue(null);
});

describe("team invite acceptance scope", () => {
  it("creates only the lobby team membership, no account-wide row", async () => {
    const req = new Request("http://console.test/team/accept/tok", {
      method: "POST",
      body: new URLSearchParams({}),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await action({ request: req, params: { token: "tok" } } as any);
    expect(res).toBeInstanceOf(Response);
    expect(m.tx.accountUser.upsert).not.toHaveBeenCalled();
    expect(m.tx.accountUser.create).not.toHaveBeenCalled();
    expect(m.tx.lobbyTeamMember.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ lobbyId: "lobby-1", userId: "u2", roleId: "role-1" }),
    });
  });
});
