import { afterEach, describe, expect, it, vi } from "vitest";

// configureCsrf() mutates module state, so each "app" gets a fresh copy of
// csrf.server.ts (two modules in one test process stand in for two apps).
async function freshCsrfModule() {
  vi.resetModules();
  return import("../csrf.server");
}

const ADMIN_SECRET = "a".repeat(64);

async function consoleApp() {
  // Default config: CSRF_SECRET / SESSION_SECRET (setup.ts), no scope.
  return freshCsrfModule();
}

async function superAdminApp() {
  const mod = await freshCsrfModule();
  mod.configureCsrf({ scope: "super-admin", getSecret: () => ADMIN_SECRET });
  return mod;
}

function postWithToken(token: string) {
  return new Request("http://localhost/x", {
    method: "POST",
    headers: { "content-type": "application/json", "X-CSRF-Token": token },
    body: "{}",
  });
}

afterEach(() => {
  vi.resetModules();
});

describe("configureCsrf (per-app CSRF binding)", () => {
  it("default config is unchanged: console tokens validate in console", async () => {
    const consoleCsrf = await consoleApp();
    const token = consoleCsrf.generateCsrfToken();
    expect(consoleCsrf.validateCsrfToken(token)).toBe(true);
    await expect(consoleCsrf.csrfProtect(postWithToken(token))).resolves.toBeUndefined();
  });

  it("super-admin rejects a console-issued token", async () => {
    const consoleToken = (await consoleApp()).generateCsrfToken();
    const adminCsrf = await superAdminApp();
    expect(adminCsrf.validateCsrfToken(consoleToken)).toBe(false);
    await expect(adminCsrf.csrfProtect(postWithToken(consoleToken))).rejects.toSatisfy(
      (err: unknown) => err instanceof Response && err.status === 403,
    );
  });

  it("super-admin accepts its own token", async () => {
    const adminCsrf = await superAdminApp();
    const token = adminCsrf.generateCsrfToken();
    expect(adminCsrf.validateCsrfToken(token)).toBe(true);
    await expect(adminCsrf.csrfProtect(postWithToken(token))).resolves.toBeUndefined();
  });

  it("console rejects a super-admin-issued token", async () => {
    const adminToken = (await superAdminApp()).generateCsrfToken();
    const consoleCsrf = await consoleApp();
    expect(consoleCsrf.validateCsrfToken(adminToken)).toBe(false);
  });

  it("the scope is bound into the HMAC, not just the secret", async () => {
    const a = await freshCsrfModule();
    a.configureCsrf({ scope: "app-a", getSecret: () => ADMIN_SECRET });
    const tokenA = a.generateCsrfToken();
    const b = await freshCsrfModule();
    b.configureCsrf({ scope: "app-b", getSecret: () => ADMIN_SECRET });
    expect(b.validateCsrfToken(tokenA)).toBe(false);
  });

  it("rejects invalid scopes and short secrets", async () => {
    const mod = await freshCsrfModule();
    expect(() => mod.configureCsrf({ scope: "", getSecret: () => ADMIN_SECRET })).toThrow();
    expect(() => mod.configureCsrf({ scope: "bad scope", getSecret: () => ADMIN_SECRET })).toThrow();
    mod.configureCsrf({ scope: "short", getSecret: () => "too-short" });
    expect(() => mod.generateCsrfToken()).toThrow(/at least 32/);
  });
});

describe("getCsrfToken with a stale session token", () => {
  it("replaces a session token that no longer validates under the app's CSRF config", async () => {
    vi.resetModules();
    const csrf = await import("../csrf.server");
    const session = await import("../session.server");

    // Seal a session carrying a token minted under the default config.
    const staleToken = csrf.generateCsrfToken();
    const res = await session.createSessionResponse(
      { userId: "u1", csrfToken: staleToken },
      new Request("http://localhost/"),
      "/",
    );
    const cookie = res.headers.get("set-cookie")!.split(";")[0];

    // The app now opts in to a scope (e.g. after deploying this change).
    csrf.configureCsrf({ scope: "super-admin", getSecret: () => ADMIN_SECRET });
    const token = await session.getCsrfToken(
      new Request("http://localhost/", { headers: { cookie } }),
    );
    expect(token).not.toBe(staleToken);
    expect(csrf.validateCsrfToken(token)).toBe(true);
  });
});
