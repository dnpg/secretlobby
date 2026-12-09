// Every super-admin route loader and action must refuse a request that does
// not carry a DB-verified *staff* session, on its own, without relying on
// the parent `_layout` loader. With single-fetch, a data request such as
// `GET /lobbies.data?_routes=routes/_layout.lobbies` runs only the child
// loader, so a child that trusted its parent would leak data.
//
// Route modules are enumerated from disk, so a newly added route is covered
// automatically. Only the routes in PUBLIC_ROUTES may skip the guard.
//
// The real `requireAdminSession` (app/lib/auth.server.ts) runs here; only
// the session cookie (`getSession`) and the database are mocked.
import { readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockSession: Record<string, unknown> = {};

/** Rows the mocked `prisma.staff.findUnique` knows about, by userId. */
const staffRows = new Map<string, { role: "OWNER" | "ADMIN" }>();

/** Every prisma call other than the staff lookup, e.g. "lobby.findMany". */
const otherPrismaCalls: string[] = [];

/** Deep proxy: any property chain ending in a call records it and resolves to null. */
function recordingProxy(pathSoFar: string[]): any {
  const fn = (..._args: unknown[]) => {
    otherPrismaCalls.push(pathSoFar.join("."));
    return Promise.resolve(null);
  };
  return new Proxy(fn, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      if (typeof prop === "symbol") return undefined;
      return recordingProxy([...pathSoFar, prop]);
    },
  });
}

const staffFindUnique = vi.fn(async (args: { where: { userId: string } }) => {
  return staffRows.get(args.where.userId) ?? null;
});

const prismaMock = new Proxy(
  {},
  {
    get(_t, prop) {
      if (prop === "then" || typeof prop === "symbol") return undefined;
      if (prop === "staff") return { findUnique: staffFindUnique };
      return recordingProxy([prop]);
    },
  },
);

/** Module namespace stand-in where every named export is a stub. */
function stubModule(overrides: Record<string, unknown> = {}) {
  return new Proxy(overrides, {
    get(target, prop) {
      if (prop in target) return (target as any)[prop];
      if (prop === "then" || typeof prop === "symbol") return undefined;
      return recordingProxy([`<${String(prop)}>`]);
    },
    has() {
      return true;
    },
  });
}

vi.mock("@secretlobby/db", () => stubModule({ prisma: prismaMock }));
vi.mock("@secretlobby/storage", () => stubModule());
vi.mock("@secretlobby/email", () => stubModule());
vi.mock("@secretlobby/payments", () => stubModule());

vi.mock("@secretlobby/auth", () =>
  stubModule({
    configureSessionCookie: vi.fn(),
    getSession: vi.fn(async (_request: Request) => ({
      session: mockSession,
      response: new Response(),
    })),
    isStaff: (s: Record<string, unknown>) => s?.staffRole === "OWNER" || s?.staffRole === "ADMIN",
    isStaffOwner: (s: Record<string, unknown>) => s?.staffRole === "OWNER",
    // A console-style check; super-admin must NOT rely on it.
    isAdmin: (s: Record<string, unknown>) =>
      Boolean(s?.isAdmin) || s?.currentAccountRole === "OWNER" || s?.currentAccountRole === "ADMIN",
    getCsrfToken: vi.fn(async () => "csrf"),
  }),
);

// ---------------------------------------------------------------------------
// Route enumeration
// ---------------------------------------------------------------------------

const ROUTES_DIR = path.resolve(__dirname, "..");

// Routes that are intentionally reachable without a staff session.
const PUBLIC_ROUTES = new Set(["login.tsx", "logout.tsx"]);

const routeFiles = readdirSync(ROUTES_DIR)
  .filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".d.ts"))
  .sort();

const protectedRouteFiles = routeFiles.filter((f) => !PUBLIC_ROUTES.has(f));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRequest(method: "GET" | "POST") {
  return new Request("http://admin.test/some/path", {
    method,
    ...(method === "POST"
      ? {
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "intent=delete&id=x",
        }
      : {}),
  });
}

async function expectRedirectToLogin(run: () => Promise<unknown>) {
  let response: unknown;
  try {
    response = await run();
  } catch (err) {
    response = err;
  }
  if (!(response instanceof Response)) {
    throw new Error(`Expected a redirect Response to /login, got: ${String(response)}`);
  }
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/login");
}

const PARAMS = { accountId: "acc-1", lobbyId: "lob-1", userId: "user-1", key: "k", feedbackId: "f-1", ipAddress: "1.2.3.4" };

const SESSIONS: Record<string, Record<string, unknown>> = {
  unauthenticated: {},
  "console account OWNER (shared-cookie session)": {
    userId: "console-user",
    isAuthenticated: true,
    isAdmin: true,
    currentAccountId: "acc-1",
    currentAccountRole: "OWNER",
  },
  "staffRole flag but no Staff row (revoked)": {
    userId: "revoked-user",
    staffRole: "OWNER",
  },
};

beforeEach(() => {
  for (const key of Object.keys(mockSession)) delete mockSession[key];
  staffRows.clear();
  otherPrismaCalls.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("route enumeration", () => {
  it("finds the route modules", () => {
    expect(protectedRouteFiles.length).toBeGreaterThan(20);
    expect(protectedRouteFiles).toContain("_layout.lobbies.tsx");
    expect(protectedRouteFiles).toContain("_layout.accounts.$accountId.visitors.tsx");
  });
});

describe.each(protectedRouteFiles)("%s", (file) => {
  for (const [label, session] of Object.entries(SESSIONS)) {
    it(`loader and action reject: ${label}`, async () => {
      Object.assign(mockSession, structuredClone(session));
      const mod = await import(/* @vite-ignore */ path.join(ROUTES_DIR, file));

      if (typeof mod.loader === "function") {
        await expectRedirectToLogin(() =>
          mod.loader({ request: makeRequest("GET"), params: PARAMS, context: {} }),
        );
      }
      if (typeof mod.action === "function") {
        await expectRedirectToLogin(() =>
          mod.action({ request: makeRequest("POST"), params: PARAMS, context: {} }),
        );
      }
      // Nothing beyond the staff lookup may touch the database.
      expect(otherPrismaCalls).toEqual([]);
    });
  }
});

describe("requireAdminSession", () => {
  it("accepts a staff session that has a Staff row, using the DB role", async () => {
    const { requireAdminSession } = await import("~/lib/auth.server");
    Object.assign(mockSession, { userId: "staff-1", staffRole: "OWNER" });
    staffRows.set("staff-1", { role: "ADMIN" });

    const session = await requireAdminSession(makeRequest("GET"));
    expect(session.userId).toBe("staff-1");
    // Demotion in the DB takes effect even though the cookie says OWNER.
    expect(session.staffRole).toBe("ADMIN");
    expect(staffFindUnique).toHaveBeenCalledWith({
      where: { userId: "staff-1" },
      select: { role: true },
    });
  });

  it("looks the Staff row up once per request", async () => {
    const { requireAdminSession } = await import("~/lib/auth.server");
    Object.assign(mockSession, { userId: "staff-1", staffRole: "ADMIN" });
    staffRows.set("staff-1", { role: "ADMIN" });
    const request = makeRequest("GET");
    await requireAdminSession(request);
    await requireAdminSession(request);
    expect(staffFindUnique).toHaveBeenCalledTimes(1);
  });
});

describe("_layout middleware", () => {
  it("is exported and blocks non-staff requests before any child loader runs", async () => {
    const mod = await import("../_layout");
    expect(Array.isArray(mod.middleware)).toBe(true);
    expect(mod.middleware.length).toBeGreaterThan(0);

    for (const session of Object.values(SESSIONS)) {
      for (const key of Object.keys(mockSession)) delete mockSession[key];
      Object.assign(mockSession, structuredClone(session));
      const next = vi.fn(async () => new Response("child data"));
      await expectRedirectToLogin(async () => {
        for (const mw of mod.middleware) {
          await (mw as any)({ request: makeRequest("GET"), params: {}, context: {} }, next);
        }
      });
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("calls next() for a verified staff session", async () => {
    const mod = await import("../_layout");
    Object.assign(mockSession, { userId: "staff-1", staffRole: "OWNER" });
    staffRows.set("staff-1", { role: "OWNER" });
    const next = vi.fn(async () => new Response("child data"));
    const result = await (mod.middleware[0] as any)(
      { request: makeRequest("GET"), params: {}, context: {} },
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(await (result as Response).text()).toBe("child data");
  });
});
