// Saving "Public" must clear the identity flags. Previously "Email required"
// set identityEmail = true and switching back to "Public" left it on, so the
// lobby kept showing an email wall.
import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = {
  lobby: { update: vi.fn(async () => ({})) },
};
vi.mock("@secretlobby/db", () => ({ prisma: prismaMock }));
vi.mock("@secretlobby/auth/lobby-access", () => ({
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
  isValidEmailShape: () => true,
}));

function savedData(): Record<string, unknown> {
  const calls = prismaMock.lobby.update.mock.calls as unknown as Array<[{ data: Record<string, unknown> }]>;
  return calls[0][0].data;
}

beforeEach(() => vi.clearAllMocks());

describe("updateLobbyAccessSettings identity flags", () => {
  it("PUBLIC clears identityEmail and identityGoogle even if the form sent them on", async () => {
    const { updateLobbyAccessSettings } = await import("../lobby-access.server");
    const result = await updateLobbyAccessSettings("lobby-1", {
      accessPolicy: "PUBLIC",
      identityEmail: true,
      identityGoogle: true,
      passwordRequired: false,
      allowedDomains: [],
    });
    expect(result).toEqual({ ok: true });
    expect(savedData()).toMatchObject({
      accessPolicy: "PUBLIC",
      identityEmail: false,
      identityGoogle: false,
    });
  });

  it("PUBLIC + password (the Password mode) keeps the gate and clears identity", async () => {
    const { updateLobbyAccessSettings } = await import("../lobby-access.server");
    await updateLobbyAccessSettings("lobby-1", {
      accessPolicy: "PUBLIC",
      identityEmail: true,
      identityGoogle: false,
      passwordRequired: true,
      allowedDomains: [],
    });
    expect(savedData()).toMatchObject({
      passwordRequired: true,
      identityEmail: false,
      identityGoogle: false,
    });
  });

  it("EMAIL_REQUIRED forces identityEmail on and keeps Google as chosen", async () => {
    const { updateLobbyAccessSettings } = await import("../lobby-access.server");
    await updateLobbyAccessSettings("lobby-1", {
      accessPolicy: "EMAIL_REQUIRED",
      identityEmail: false,
      identityGoogle: true,
      passwordRequired: false,
      allowedDomains: [],
    });
    expect(savedData()).toMatchObject({ identityEmail: true, identityGoogle: true });
  });

  it("INVITE_ONLY keeps the submitted identity flags", async () => {
    const { updateLobbyAccessSettings } = await import("../lobby-access.server");
    await updateLobbyAccessSettings("lobby-1", {
      accessPolicy: "INVITE_ONLY",
      identityEmail: false,
      identityGoogle: true,
      passwordRequired: false,
      allowedDomains: [],
    });
    expect(savedData()).toMatchObject({ identityEmail: false, identityGoogle: true });
  });
});
