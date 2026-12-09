import { describe, expect, it } from "vitest";
import { emailsMatch } from "../email-match";

describe("emailsMatch", () => {
  it("is case- and whitespace-insensitive", () => {
    expect(emailsMatch(" Fan@Example.com ", "fan@example.com")).toBe(true);
  });
  it("rejects different addresses", () => {
    expect(emailsMatch("a@example.com", "b@example.com")).toBe(false);
  });
  it("never matches missing values", () => {
    expect(emailsMatch(undefined, undefined)).toBe(false);
    expect(emailsMatch("", "")).toBe(false);
    expect(emailsMatch(null, "a@example.com")).toBe(false);
  });
});
