import { describe, it, expect } from "vitest";
import { csrfProtect, generateCsrfToken } from "../csrf.server";
import { getCsrfToken } from "../session.server";

// `getCsrfSecret()` (in csrf.server.ts) requires CSRF_SECRET or
// SESSION_SECRET to be >= 32 chars; setup.ts sets SESSION_SECRET for the
// whole suite.

function tamper(token: string): string {
  const [randomValue, hmac] = token.split(".");
  // Flip the last hex character of the HMAC so the signature no longer
  // matches, without otherwise changing the token's shape.
  const lastChar = hmac[hmac.length - 1];
  const flipped = lastChar === "0" ? "1" : "0";
  return `${randomValue}.${hmac.slice(0, -1)}${flipped}`;
}

async function expectForbidden(promise: Promise<unknown>) {
  await expect(promise).rejects.toSatisfy((err: unknown) => {
    expect(err).toBeInstanceOf(Response);
    expect((err as Response).status).toBe(403);
    return true;
  });
}

describe("csrfProtect", () => {
  it("passes GET requests through without a token", async () => {
    const request = new Request("http://localhost/api/thing", { method: "GET" });
    await expect(csrfProtect(request)).resolves.toBeUndefined();
  });

  it("rejects a POST with no CSRF token", async () => {
    const request = new Request("http://localhost/api/thing", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    await expectForbidden(csrfProtect(request));
  });

  it("accepts a POST with a valid token in a urlencoded form field (_csrf)", async () => {
    const token = generateCsrfToken();
    const request = new Request("http://localhost/api/thing", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ _csrf: token, other: "value" }).toString(),
    });
    await expect(csrfProtect(request)).resolves.toBeUndefined();
  });

  it("accepts a POST with a valid token in a JSON body (_csrf)", async () => {
    const token = generateCsrfToken();
    const request = new Request("http://localhost/api/thing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ _csrf: token, other: "value" }),
    });
    await expect(csrfProtect(request)).resolves.toBeUndefined();
  });

  it("accepts a POST with a valid token in the X-CSRF-Token header", async () => {
    const token = generateCsrfToken();
    const request = new Request("http://localhost/api/thing", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-CSRF-Token": token,
      },
      body: JSON.stringify({}),
    });
    await expect(csrfProtect(request)).resolves.toBeUndefined();
  });

  it("rejects a tampered token", async () => {
    const token = tamper(generateCsrfToken());
    const request = new Request("http://localhost/api/thing", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-CSRF-Token": token,
      },
      body: JSON.stringify({}),
    });
    await expectForbidden(csrfProtect(request));
  });

  it("accepts a token minted via getCsrfToken() (session-issued token)", async () => {
    const request = new Request("http://localhost/api/thing", { method: "GET" });
    const token = await getCsrfToken(request);
    const postRequest = new Request("http://localhost/api/thing", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-CSRF-Token": token,
      },
      body: JSON.stringify({}),
    });
    await expect(csrfProtect(postRequest)).resolves.toBeUndefined();
  });
});
