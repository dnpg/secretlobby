// transfer.accept.$token: accepting OR declining requires the logged-in
// user's email to equal transfer.toEmail (normalized).
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  session: { userId: "u1", userEmail: "owner@example.com" } as Record<string, unknown>,
  getLobbyTransferByToken: vi.fn(),
  acceptLobbyTransfer: vi.fn(),
  declineLobbyTransferByToken: vi.fn(),
}));

vi.mock("@secretlobby/auth", () => ({
  getSession: vi.fn(async () => ({ session: m.session })),
  getCsrfToken: vi.fn(async () => "csrf"),
}));
vi.mock("@secretlobby/auth/csrf", () => ({ csrfProtect: vi.fn(async () => undefined) }));
vi.mock("@secretlobby/email", () => ({ sendLobbyTransferAcceptedEmail: vi.fn() }));
vi.mock("@secretlobby/logger/server", () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn() }),
  formatError: (e: unknown) => e,
}));
vi.mock("@secretlobby/db", () => ({ prisma: {} }));
vi.mock("~/models/queries/lobby-transfer.server", () => ({
  getLobbyTransferByToken: m.getLobbyTransferByToken,
  listOwnedAccounts: vi.fn(async () => []),
}));
vi.mock("~/models/mutations/lobby-transfer.server", () => ({
  acceptLobbyTransfer: m.acceptLobbyTransfer,
  declineLobbyTransferByToken: m.declineLobbyTransferByToken,
}));

import { action } from "../transfer.accept.$token";

function post(fields: Record<string, string>) {
  const body = new URLSearchParams(fields);
  return new Request("http://console.test/transfer/accept/tok", { method: "POST", body });
}

async function run(fields: Record<string, string>) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return action({ request: post(fields), params: { token: "tok" } } as any);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.session = { userId: "u1", userEmail: "owner@example.com" };
  m.getLobbyTransferByToken.mockResolvedValue({ id: "t1", toEmail: "recipient@example.com" });
  m.acceptLobbyTransfer.mockResolvedValue({ ok: true, lobbyId: "l1", requestedByEmail: null });
  m.declineLobbyTransferByToken.mockResolvedValue({ ok: true });
});

describe("transfer accept/decline require the recipient's email", () => {
  it("refuses accept from a different logged-in user", async () => {
    const res = await run({ intent: "accept-transfer", targetAccountId: "acc1" });
    expect(res).toMatchObject({ error: expect.stringContaining("recipient@example.com") });
    expect(m.acceptLobbyTransfer).not.toHaveBeenCalled();
  });

  it("refuses decline from a different logged-in user", async () => {
    const res = await run({ intent: "decline-transfer" });
    expect(res).toMatchObject({ error: expect.any(String) });
    expect(m.declineLobbyTransferByToken).not.toHaveBeenCalled();
  });

  it("refuses when the session has no email", async () => {
    m.session = { userId: "u1" };
    const res = await run({ intent: "decline-transfer" });
    expect(res).toMatchObject({ error: expect.any(String) });
    expect(m.declineLobbyTransferByToken).not.toHaveBeenCalled();
  });

  it("allows the recipient (case/whitespace-insensitive) to decline", async () => {
    m.session = { userId: "u1", userEmail: "  Recipient@Example.COM " };
    const res = await run({ intent: "decline-transfer" });
    expect(res).toEqual({ success: "Transfer declined" });
    expect(m.declineLobbyTransferByToken).toHaveBeenCalledWith("tok");
  });

  it("allows the recipient to accept", async () => {
    m.session = { userId: "u1", userEmail: "recipient@example.com" };
    const res = await run({ intent: "accept-transfer", targetAccountId: "acc1" });
    expect(res).toBeInstanceOf(Response);
    expect(m.acceptLobbyTransfer).toHaveBeenCalledWith("tok", "u1", "acc1");
  });
});
