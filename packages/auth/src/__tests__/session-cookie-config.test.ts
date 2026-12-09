import { afterEach, describe, expect, it, vi } from "vitest";

// configureSessionCookie() mutates module state, so each test imports a
// fresh copy of session.server.ts.
async function freshSessionModule() {
  vi.resetModules();
  return import("../session.server");
}

function cookieFrom(response: Response): string {
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error("expected Set-Cookie header");
  return setCookie.split(";")[0];
}

afterEach(() => {
  vi.resetModules();
});

const OTHER_SECRET = "z".repeat(48);

describe("configureSessionCookie", () => {
  it("defaults to the shared secretlobby-session cookie (console/lobby unchanged)", async () => {
    const mod = await freshSessionModule();
    const res = await mod.createSessionResponse(
      { userId: "u1" },
      new Request("http://localhost/"),
      "/",
    );
    expect(cookieFrom(res).startsWith("secretlobby-session=")).toBe(true);
  });

  it("uses the configured cookie name and secret", async () => {
    const mod = await freshSessionModule();
    mod.configureSessionCookie({
      cookieName: "secretlobby-admin-session",
      getPassword: () => OTHER_SECRET,
    });
    const res = await mod.createSessionResponse(
      { userId: "u1", staffRole: "OWNER" },
      new Request("http://localhost/"),
      "/",
    );
    const cookie = cookieFrom(res);
    expect(cookie.startsWith("secretlobby-admin-session=")).toBe(true);

    // Round-trips under the configured cookie.
    const { session } = await mod.getSession(
      new Request("http://localhost/", { headers: { cookie } }),
    );
    expect(session.userId).toBe("u1");
    expect(session.staffRole).toBe("OWNER");
  });

  it("does not accept a default-cookie session (sealed with SESSION_SECRET) once configured", async () => {
    // Seal a console-style session with the default config.
    const defaults = await freshSessionModule();
    const consoleRes = await defaults.createSessionResponse(
      { userId: "u1", currentAccountRole: "OWNER", staffRole: "OWNER" },
      new Request("http://localhost/"),
      "/",
    );
    const consoleCookieValue = cookieFrom(consoleRes).split("=").slice(1).join("=");

    const admin = await freshSessionModule();
    admin.configureSessionCookie({
      cookieName: "secretlobby-admin-session",
      getPassword: () => OTHER_SECRET,
    });

    // Neither the original cookie name nor the same value replayed under
    // the admin cookie name yields a session.
    for (const cookie of [
      `secretlobby-session=${consoleCookieValue}`,
      `secretlobby-admin-session=${consoleCookieValue}`,
    ]) {
      const { session } = await admin.getSession(
        new Request("http://localhost/", { headers: { cookie } }),
      );
      expect(session.userId).toBeUndefined();
      expect(session.staffRole).toBeUndefined();
    }
  });

  it("fails closed when the configured secret is missing or too short", async () => {
    const mod = await freshSessionModule();
    mod.configureSessionCookie({
      cookieName: "secretlobby-admin-session",
      getPassword: () => "short",
    });
    await expect(mod.getSession(new Request("http://localhost/"))).rejects.toThrow(
      /at least 32 characters/,
    );
  });

  it("refuses to reuse the default cookie name", async () => {
    const mod = await freshSessionModule();
    expect(() =>
      mod.configureSessionCookie({
        cookieName: "secretlobby-session",
        getPassword: () => OTHER_SECRET,
      }),
    ).toThrow();
  });
});
