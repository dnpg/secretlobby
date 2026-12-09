// Login bootstrap + CSRF scoping for the super-admin login action.
//
// 1. With an empty Staff table, only the user whose email equals
//    SUPER_ADMIN_EMAIL (trimmed, case-insensitive) is auto-provisioned as the
//    first OWNER. Any other user who can authenticate is refused.
// 2. The login form's CSRF token is super-admin scoped: a token minted by an
//    app using the default (console/lobby) CSRF config is rejected, a token
//    minted by super-admin is accepted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac, randomBytes } from "node:crypto";

const SESSION_SECRET = "s".repeat(48);
process.env.SESSION_SECRET = SESSION_SECRET;
delete process.env.SUPER_ADMIN_SESSION_SECRET;
delete process.env.CSRF_SECRET;

const authMock = vi.hoisted(() => ({
  authenticateWithPassword: vi.fn(),
  createSessionResponse: vi.fn(
    async () => new Response(null, { status: 302, headers: { Location: "/" } }),
  ),
  // Unauthenticated (used by requireAdminSession in the loader).
  getSession: vi.fn(async () => ({ session: {}, response: new Response() })),
  isStaff: vi.fn(() => false),
  isGoogleConfigured: vi.fn(() => false),
  configureSessionCookie: vi.fn(),
  destroySession: vi.fn(),
  getCsrfToken: vi.fn(async () => "unused"),
}));
vi.mock("@secretlobby/auth", () => authMock);

vi.mock("@secretlobby/auth/rate-limit", () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true })),
  createRateLimitResponse: vi.fn(),
  resetRateLimit: vi.fn(async () => undefined),
  RATE_LIMIT_CONFIGS: { LOGIN: {} },
}));

const prismaMock = vi.hoisted(() => ({
  staff: {
    findFirst: vi.fn(async () => null),
    findUnique: vi.fn(async () => null),
    count: vi.fn(async () => 0),
    upsert: vi.fn(async ({ create }: { create: { userId: string; role: string } }) => ({
      id: "staff-1",
      ...create,
    })),
  },
}));
vi.mock("@secretlobby/db", () => ({ prisma: prismaMock }));

const ADMIN_EMAIL = "Owner@Example.com";

function loginRequest(csrf: string, email = "someone@example.com") {
  return new Request("http://admin.test/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ _csrf: csrf, email, password: "pw" }).toString(),
  });
}

/** A token exactly as an app on the default CSRF config (console, lobby)
 * mints it: HMAC(SESSION_SECRET, randomValue). */
function consoleStyleToken(): string {
  const randomValue = randomBytes(32).toString("hex");
  const hmac = createHmac("sha256", SESSION_SECRET).update(randomValue).digest("hex");
  return `${randomValue}.${hmac}`;
}

async function superAdminToken(): Promise<string> {
  // login.tsx -> ~/lib/auth.server -> session-config.server has already run
  // configureCsrf() on this (shared) module instance.
  const { generateCsrfToken } = await import("@secretlobby/auth/csrf");
  return generateCsrfToken();
}

function authenticateAs(email: string) {
  authMock.authenticateWithPassword.mockResolvedValueOnce({
    success: true,
    user: { id: `user-${email}`, email, name: null },
  });
}

beforeEach(() => {
  process.env.SUPER_ADMIN_EMAIL = `  ${ADMIN_EMAIL}  `;
  prismaMock.staff.count.mockResolvedValue(0);
  prismaMock.staff.findFirst.mockResolvedValue(null);
});

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.SUPER_ADMIN_EMAIL;
});

describe("super-admin login bootstrap", () => {
  it("rejects a non-SUPER_ADMIN_EMAIL user when the Staff table is empty", async () => {
    const { action } = await import("../login");
    authenticateAs("intruder@example.com");

    const result = await action({
      request: loginRequest(await superAdminToken(), "intruder@example.com"),
      params: {},
      context: {},
    } as any);

    expect(result).toEqual({ error: "This account does not have Super Admin access." });
    expect(prismaMock.staff.upsert).not.toHaveBeenCalled();
    expect(authMock.createSessionResponse).not.toHaveBeenCalled();
  });

  it("provisions the SUPER_ADMIN_EMAIL user (normalized) as first OWNER", async () => {
    const { action } = await import("../login");
    authenticateAs("owner@example.com");

    const result = await action({
      request: loginRequest(await superAdminToken(), "owner@example.com"),
      params: {},
      context: {},
    } as any);

    expect(result).toBeInstanceOf(Response);
    expect(prismaMock.staff.upsert).toHaveBeenCalledWith({
      where: { userId: "user-owner@example.com" },
      update: { role: "OWNER" },
      create: { userId: "user-owner@example.com", role: "OWNER" },
    });
    expect(authMock.createSessionResponse).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-owner@example.com", staffRole: "OWNER" }),
      expect.any(Request),
      "/",
    );
  });

  it("does not re-provision the SUPER_ADMIN_EMAIL user once Staff exist", async () => {
    const { action } = await import("../login");
    prismaMock.staff.count.mockResolvedValue(1);
    authenticateAs("owner@example.com");

    const result = await action({
      request: loginRequest(await superAdminToken(), "owner@example.com"),
      params: {},
      context: {},
    } as any);

    expect(result).toEqual({ error: "This account does not have Super Admin access." });
    expect(prismaMock.staff.upsert).not.toHaveBeenCalled();
  });

  it("provisions nobody when SUPER_ADMIN_EMAIL is unset", async () => {
    delete process.env.SUPER_ADMIN_EMAIL;
    const { action } = await import("../login");
    authenticateAs("owner@example.com");

    const result = await action({
      request: loginRequest(await superAdminToken(), "owner@example.com"),
      params: {},
      context: {},
    } as any);

    expect(result).toEqual({ error: "This account does not have Super Admin access." });
    expect(prismaMock.staff.count).not.toHaveBeenCalled();
    expect(prismaMock.staff.upsert).not.toHaveBeenCalled();
  });
});

describe("super-admin CSRF scope", () => {
  it("rejects a console-issued (default-config) token", async () => {
    const { action } = await import("../login");
    authenticateAs("owner@example.com");

    const err = await action({
      request: loginRequest(consoleStyleToken(), "owner@example.com"),
      params: {},
      context: {},
    } as any).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(Response);
    expect((err as Response).status).toBe(403);
    expect(authMock.authenticateWithPassword).not.toHaveBeenCalled();
  });

  it("accepts a super-admin-issued token", async () => {
    const { validateCsrfToken } = await import("@secretlobby/auth/csrf");
    await import("../login");
    const token = await superAdminToken();
    expect(validateCsrfToken(token)).toBe(true);
    expect(validateCsrfToken(consoleStyleToken())).toBe(false);
  });

  it("login loader hands out a super-admin-scoped token", async () => {
    const { loader } = await import("../login");
    // getCsrfToken comes from the mocked @secretlobby/auth; wire it to the
    // real (configured) generator to check what the page would embed.
    const { generateCsrfToken, validateCsrfToken } = await import("@secretlobby/auth/csrf");
    authMock.getCsrfToken.mockImplementationOnce(async () => generateCsrfToken());
    const data = (await loader({
      request: new Request("http://admin.test/login"),
      params: {},
      context: {},
    } as any)) as { csrfToken: string };
    expect(validateCsrfToken(data.csrfToken)).toBe(true);
  });
});
