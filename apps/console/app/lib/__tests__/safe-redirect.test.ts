import { describe, expect, it } from "vitest";
import { safeRedirect } from "../safe-redirect";

describe("safeRedirect", () => {
  it.each([
    "/",
    "/lobbies",
    "/lobby/abc/settings?tab=team",
    "/team/accept/abc123",
    "/path#hash",
  ])("allows same-origin path %s", (v) => {
    expect(safeRedirect(v)).toBe(v);
  });

  it.each([
    ["absolute", "https://evil.example"],
    ["protocol-relative", "//evil.example"],
    ["backslash", "/\\evil.example"],
    ["no leading slash", "evil.example"],
    ["javascript:", "javascript:alert(1)"],
    ["raw tab", "/\t/evil.example"],
    ["raw newline", "/\n/evil.example"],
    ["raw CR", "/\r/evil.example"],
    ["raw NUL", "/\x00/evil.example"],
    ["DEL", "/\x7f/evil.example"],
    ["encoded tab", "/%09/evil.example"],
    ["encoded newline", "/%0a/evil.example"],
    ["encoded CR", "/%0D/evil.example"],
    ["encoded backslash", "/%5Cevil.example"],
    ["encoded slash", "/%2F/evil.example"],
    ["malformed encoding", "/%E0%A4%A"],
  ])("rejects %s", (_label, v) => {
    expect(safeRedirect(v)).toBe("/");
  });

  it("uses the fallback for non-strings", () => {
    expect(safeRedirect(null, "/home")).toBe("/home");
    expect(safeRedirect(undefined, "/home")).toBe("/home");
  });

  it("trims surrounding whitespace before checking", () => {
    expect(safeRedirect("  /lobbies  ")).toBe("/lobbies");
    expect(safeRedirect("  //evil.example")).toBe("/");
  });
});
