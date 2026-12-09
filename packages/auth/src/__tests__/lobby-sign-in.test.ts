// The lobby sign-in gate must ignore identity flags on PUBLIC lobbies, so a
// lobby switched from "Email required" back to "Public" (which used to leave
// identityEmail = true behind) doesn't show an email wall.
import { describe, expect, it, vi } from "vitest";

vi.mock("@secretlobby/db", () => ({ prisma: {} }));

import { effectiveLobbyIdentity, lobbyRequiresSignIn } from "../lobby-access.server";

type Policy = "PUBLIC" | "EMAIL_REQUIRED" | "INVITE_ONLY" | "DOMAIN_ALLOWLIST" | "REQUEST_ACCESS";

function lobby(
  accessPolicy: Policy,
  flags: Partial<{ identityEmail: boolean; identityGoogle: boolean; passwordRequired: boolean }> = {},
) {
  return {
    accessPolicy,
    identityEmail: false,
    identityGoogle: false,
    passwordRequired: false,
    ...flags,
  };
}

describe("lobbyRequiresSignIn", () => {
  it("PUBLIC with no flags is open", () => {
    expect(lobbyRequiresSignIn(lobby("PUBLIC"))).toBe(false);
  });

  it("PUBLIC ignores stale identity flags", () => {
    expect(lobbyRequiresSignIn(lobby("PUBLIC", { identityEmail: true }))).toBe(false);
    expect(lobbyRequiresSignIn(lobby("PUBLIC", { identityGoogle: true }))).toBe(false);
    expect(
      effectiveLobbyIdentity(lobby("PUBLIC", { identityEmail: true, identityGoogle: true })),
    ).toEqual({ identityEmail: false, identityGoogle: false });
  });

  it("PUBLIC + password still requires the password", () => {
    expect(lobbyRequiresSignIn(lobby("PUBLIC", { passwordRequired: true, identityEmail: true }))).toBe(true);
  });

  it("EMAIL_REQUIRED always requires sign-in, with email identity implied", () => {
    expect(lobbyRequiresSignIn(lobby("EMAIL_REQUIRED"))).toBe(true);
    expect(effectiveLobbyIdentity(lobby("EMAIL_REQUIRED"))).toEqual({
      identityEmail: true,
      identityGoogle: false,
    });
  });

  it("non-PUBLIC policies honour their identity flags", () => {
    expect(lobbyRequiresSignIn(lobby("INVITE_ONLY", { identityGoogle: true }))).toBe(true);
    expect(lobbyRequiresSignIn(lobby("DOMAIN_ALLOWLIST", { identityEmail: true }))).toBe(true);
    expect(lobbyRequiresSignIn(lobby("REQUEST_ACCESS", { identityEmail: true }))).toBe(true);
  });
});
