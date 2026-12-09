import { describe, expect, it, vi } from "vitest";

vi.mock("@secretlobby/auth/lobby-access", () => ({
  checkLobbyAccess: vi.fn(),
  issueLobbyMagicLink: vi.fn(),
  requestLobbyAccess: vi.fn(),
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
  isValidEmailShape: () => true,
  LOBBY_MAGIC_LINK_TTL_MS: 7 * 24 * 60 * 60 * 1000,
}));
vi.mock("@secretlobby/auth/lobby-password", () => ({ verifyLobbyPassword: vi.fn() }));
vi.mock("@secretlobby/email", () => ({
  sendLobbyMagicLinkEmail: vi.fn(),
  sendLobbyAccessRequestedEmail: vi.fn(),
}));

import { ACCESS_REQUEST_LIMITS, parseAccessRequestFields } from "../login-page.server";

function fd(fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

describe("parseAccessRequestFields", () => {
  it("passes normal input through, trimmed", () => {
    expect(parseAccessRequestFields(fd({ email: " a@b.co ", name: " Ann ", message: " hi " }))).toEqual({
      ok: true,
      emailRaw: "a@b.co",
      name: "Ann",
      message: "hi",
    });
  });

  it("truncates name and message to their caps", () => {
    const r = parseAccessRequestFields(
      fd({ email: "a@b.co", name: "n".repeat(5000), message: "m".repeat(50_000) }),
    );
    if (!r.ok) throw new Error("expected ok");
    expect(r.name.length).toBe(ACCESS_REQUEST_LIMITS.name);
    expect(r.message.length).toBe(ACCESS_REQUEST_LIMITS.message);
  });

  it("rejects an over-long email", () => {
    const r = parseAccessRequestFields(fd({ email: `${"a".repeat(300)}@b.co` }));
    expect(r.ok).toBe(false);
  });

  it("handles missing fields", () => {
    expect(parseAccessRequestFields(fd({}))).toEqual({ ok: true, emailRaw: "", name: "", message: "" });
  });
});
