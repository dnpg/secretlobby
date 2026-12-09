// The magic-link route must check access BEFORE consuming the token —
// consuming stamps the visitor ACTIVE, which must never happen for a
// refused (or REQUESTED/DENIED) visitor.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  peek: vi.fn(),
  consume: vi.fn(),
  check: vi.fn(),
  authenticate: vi.fn(async () => new Response(null, { status: 302, headers: { Location: "/" } })),
  lobby: vi.fn(),
}));

vi.mock("@secretlobby/auth", () => ({ authenticateForLobby: m.authenticate }));
vi.mock("@secretlobby/auth/lobby-access", () => ({
  peekLobbyMagicLink: m.peek,
  consumeLobbyMagicLink: m.consume,
  checkLobbyAccess: m.check,
}));
vi.mock("@secretlobby/db", () => ({ prisma: { lobby: { findUnique: m.lobby } } }));
vi.mock("~/lib/subdomain.server", () => ({
  resolveTenant: vi.fn(async () => ({ account: { id: "acc1" } })),
}));

import { loader } from "../auth.magic.$token";

const lobbyUser = { id: "lu1", lobbyId: "lobby-1", email: "fan@example.com" };

async function run() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return await loader({ request: new Request("http://l.test/auth/magic/tok"), params: { token: "tok" } } as any);
  } catch (thrown) {
    return thrown as Response;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  m.lobby.mockResolvedValue({
    id: "lobby-1",
    slug: "l",
    isDefault: true,
    accountId: "acc1",
    accessPolicy: "REQUEST_ACCESS",
    allowedDomains: [],
  });
});

describe("auth.magic.$token", () => {
  it("does not consume when the policy check refuses", async () => {
    m.peek.mockResolvedValue({ ok: true, lobbyUser });
    m.check.mockResolvedValue({ allowed: false, reason: "not_approved" });
    const res = (await run()) as Response;
    expect(res.headers.get("Location")).toContain("reason=not_authorized");
    expect(m.consume).not.toHaveBeenCalled();
    expect(m.authenticate).not.toHaveBeenCalled();
  });

  it("refuses REQUESTED/DENIED rows reported by peek", async () => {
    m.peek.mockResolvedValue({ ok: false, reason: "not_approved" });
    const res = (await run()) as Response;
    expect(res.headers.get("Location")).toContain("reason=not_authorized");
    expect(m.check).not.toHaveBeenCalled();
    expect(m.consume).not.toHaveBeenCalled();
  });

  it("consumes only after the check passes, then authenticates", async () => {
    m.peek.mockResolvedValue({ ok: true, lobbyUser });
    m.check.mockResolvedValue({ allowed: true });
    m.consume.mockResolvedValue({ ok: true, lobbyUser });
    await run();
    expect(m.check.mock.invocationCallOrder[0]).toBeLessThan(m.consume.mock.invocationCallOrder[0]);
    expect(m.authenticate).toHaveBeenCalledWith(expect.any(Request), "lobby-1", "/", "lu1");
  });

  it("does not authenticate if the consume loses a race", async () => {
    m.peek.mockResolvedValue({ ok: true, lobbyUser });
    m.check.mockResolvedValue({ allowed: true });
    m.consume.mockResolvedValue({ ok: false, reason: "not_found" });
    const res = (await run()) as Response;
    expect(res.headers.get("Location")).toContain("reason=used_or_invalid");
    expect(m.authenticate).not.toHaveBeenCalled();
  });
});
