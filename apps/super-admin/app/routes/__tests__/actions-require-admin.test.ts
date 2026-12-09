// Regression tests: every action below must refuse an unauthenticated POST
// (redirect to /login, no mutation performed) rather than silently
// executing. `getSession` is mocked to return `{ session: {} }` (no
// `userId`), which is what an unauthenticated request looks like.
//
// Several of these routes are being wired up (by another agent, in
// parallel) to call a shared `requireAdminSession` helper from
// `apps/super-admin/app/lib/auth.server.ts` (wrapping
// `getSession`/`requireUserAuth`/`isAdmin` from "@secretlobby/auth"). These
// tests assert the *contract* — unauthenticated POST -> 302 redirect to
// /login, no mutation called — not any particular implementation, so they
// pass equally for a route that already guards itself inline (e.g.
// `_layout.maintenance.tsx`, `_layout.integrations.stripe.tsx`, which define
// their own local `requireAdminSession` today) and for one that doesn't yet
// have a guard at all (expected to fail until the other agent's change
// lands — see the report for which routes currently fail).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Mutable "session" object every route's `getSession()` call resolves to.
// Empty object == unauthenticated (no `userId`).
const mockSession: Record<string, unknown> = {};

vi.mock("@secretlobby/auth", () => ({
  getSession: vi.fn(async (_request: Request) => ({
    session: mockSession,
    response: new Response(),
  })),
  requireUserAuth: vi.fn((session: Record<string, unknown>, redirectTo = "/login") => {
    if (!session?.userId) {
      throw new Response(null, { status: 302, headers: { Location: redirectTo } });
    }
  }),
  isAdmin: vi.fn((session: Record<string, unknown>) => {
    if (session?.isAdmin) return true;
    const role = session?.currentAccountRole;
    return role === "OWNER" || role === "ADMIN";
  }),
  // Used by the real `requireAdminSession` (app/lib/auth.server.ts).
  isStaff: vi.fn((session: Record<string, unknown>) => {
    return session?.staffRole === "OWNER" || session?.staffRole === "ADMIN";
  }),
  configureSessionCookie: vi.fn(),
}));

const prismaMock = {
  staff: {
    findUnique: vi.fn(async () => null),
  },
  subscriptionPlan: {
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    findMany: vi.fn(async () => []),
    findFirst: vi.fn(async () => null),
  },
  systemSettings: {
    update: vi.fn(),
    findUnique: vi.fn(async () => null),
    upsert: vi.fn(),
  },
  user: {
    update: vi.fn(),
    findUnique: vi.fn(async () => null),
  },
  lobby: {
    findMany: vi.fn(async () => []),
    update: vi.fn(),
    count: vi.fn(async () => 0),
  },
};
vi.mock("@secretlobby/db", () => ({ prisma: prismaMock }));

const storageMock = {
  uploadFile: vi.fn(),
  getFile: vi.fn(),
  deleteFile: vi.fn(),
  listFiles: vi.fn(async () => []),
  getPublicUrl: vi.fn((key: string) => `https://cdn.example.test/${key}`),
};
vi.mock("@secretlobby/storage", () => storageMock);

const userMutationsMock = {
  updateUserAdmin: vi.fn(),
  updateAccountUserRole: vi.fn(),
  addUserToAccountAdmin: vi.fn(),
  removeUserFromAccount: vi.fn(),
  createUserAdmin: vi.fn(),
};
vi.mock("~/models/users/mutations.server", () => userMutationsMock);

const integrationMutationsMock = {
  getAllIntegrations: vi.fn(async () => []),
  upsertIntegration: vi.fn(),
  getIntegration: vi.fn(async () => null),
  getDecryptedCredentials: vi.fn(() => ({})),
  getIntegrationLogs: vi.fn(async () => []),
  updateSyncStatus: vi.fn(),
  deleteIntegration: vi.fn(),
};
vi.mock("~/models/integrations/integration.server", () => integrationMutationsMock);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function unauthPost(url: string, body: BodyInit, contentType: string): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

function formPost(url: string, fields: Record<string, string>): Request {
  return unauthPost(
    url,
    new URLSearchParams(fields).toString(),
    "application/x-www-form-urlencoded",
  );
}

function jsonPost(url: string, body: unknown): Request {
  return unauthPost(url, JSON.stringify(body), "application/json");
}

/** Runs `run()` and asserts it produced a 302 redirect Response to /login,
 * whether by throwing the Response (React Router's convention for
 * loaders/actions) or by returning it directly. */
async function expectRedirectToLogin(run: () => Promise<unknown>) {
  let response: Response;
  try {
    const result = await run();
    if (!(result instanceof Response)) {
      throw new Error(
        `Expected a redirect Response to /login, got: ${JSON.stringify(result)}`,
      );
    }
    response = result;
  } catch (err) {
    if (!(err instanceof Response)) throw err;
    response = err;
  }
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/login");
}

beforeEach(() => {
  for (const key of Object.keys(mockSession)) delete mockSession[key];
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("super-admin route actions reject unauthenticated requests", () => {
  it("_layout.users.$userId.tsx: update-profile", async () => {
    const { action } = await import("../_layout.users.$userId");
    const request = formPost("http://admin.test/users/user-1", {
      intent: "update-profile",
      email: "person@example.com",
    });
    await expectRedirectToLogin(() =>
      action({ request, params: { userId: "user-1" }, context: {} } as any),
    );
    expect(userMutationsMock.updateUserAdmin).not.toHaveBeenCalled();
  });

  it("_layout.users.new.tsx: create", async () => {
    const { action } = await import("../_layout.users.new");
    const request = formPost("http://admin.test/users/new", {
      intent: "create",
      email: "new@example.com",
      password: "correct-horse-battery-staple-1",
      confirmPassword: "correct-horse-battery-staple-1",
    });
    await expectRedirectToLogin(() => action({ request, params: {}, context: {} } as any));
    expect(userMutationsMock.createUserAdmin).not.toHaveBeenCalled();
  });

  it("_layout.plans.tsx: create", async () => {
    const { action } = await import("../_layout.plans");
    const request = formPost("http://admin.test/plans", {
      intent: "create",
      name: "Pro",
      slug: "pro",
      description: "Pro plan",
      priceMonthly: "1000",
      priceYearly: "10000",
    });
    await expectRedirectToLogin(() => action({ request, params: {}, context: {} } as any));
    expect(prismaMock.subscriptionPlan.create).not.toHaveBeenCalled();
  });

  it("_layout.settings.tsx: updatePlatform", async () => {
    const { action } = await import("../_layout.settings");
    const request = formPost("http://admin.test/settings", {
      intent: "updatePlatform",
      platformName: "SecretLobby",
      supportEmail: "support@example.com",
      allowSignups: "true",
      maintenanceMode: "false",
      prelaunchMode: "false",
    });
    await expectRedirectToLogin(() => action({ request, params: {}, context: {} } as any));
    expect(prismaMock.systemSettings.update).not.toHaveBeenCalled();
  });

  it("_layout.integrations.tsx: install", async () => {
    const { action } = await import("../_layout.integrations");
    const request = formPost("http://admin.test/integrations", {
      intent: "install",
      handle: "stripe",
    });
    await expectRedirectToLogin(() => action({ request, params: {}, context: {} } as any));
    expect(integrationMutationsMock.upsertIntegration).not.toHaveBeenCalled();
  });

  it("api.favicon.generate.ts: updateManifest", async () => {
    const { action } = await import("../api.favicon.generate");
    const request = jsonPost("http://admin.test/api/favicon/generate", {
      intent: "updateManifest",
      manifestName: "SecretLobby",
    });
    await expectRedirectToLogin(() => action({ request } as any));
    expect(prismaMock.systemSettings.update).not.toHaveBeenCalled();
  });

  it("_layout.maintenance.tsx: encrypt-passwords", async () => {
    const { action } = await import("../_layout.maintenance");
    const request = formPost("http://admin.test/maintenance", {
      intent: "encrypt-passwords",
    });
    await expectRedirectToLogin(() => action({ request, params: {}, context: {} } as any));
    expect(prismaMock.lobby.update).not.toHaveBeenCalled();
  });

  it("_layout.integrations.stripe.tsx: save", async () => {
    const { action } = await import("../_layout.integrations.stripe");
    const request = formPost("http://admin.test/integrations/stripe", {
      intent: "save",
      mode: "test",
      publishableKey: "pk_test_123",
      secretKey: "sk_test_123",
      enabled: "true",
    });
    await expectRedirectToLogin(() => action({ request, params: {}, context: {} } as any));
    expect(integrationMutationsMock.upsertIntegration).not.toHaveBeenCalled();
  });
});
