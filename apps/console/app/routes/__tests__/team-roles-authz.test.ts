// _layout.lobby.team action: account-wide TeamRole edits need account
// OWNER/ADMIN; nobody changes their own role; non-owners can't hand out
// permissions they don't hold.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  permissions: {} as Record<string, boolean>,
  mutations: {
    createTeamRole: vi.fn(async () => ({ ok: true, id: "r-new" })),
    updateTeamRole: vi.fn(async () => ({ ok: true, id: "r1" })),
    deleteTeamRole: vi.fn(async () => ({ ok: true, id: "r1" })),
    inviteTeamMember: vi.fn(async () => ({ ok: true, kind: "added", memberId: "m9" })),
    updateTeamMemberRole: vi.fn(async () => ({ ok: true })),
    removeTeamMember: vi.fn(),
    revokeTeamInvite: vi.fn(),
    resendTeamInvite: vi.fn(),
    setTeamMemberOwner: vi.fn(),
  },
  prisma: {
    teamRole: { findFirst: vi.fn() },
    lobbyTeamMember: { findFirst: vi.fn() },
  },
}));

vi.mock("@secretlobby/auth/lobby-permissions", () => ({
  requireLobbyPermission: vi.fn(async () => ({
    session: { userId: "actor", userEmail: "actor@example.com" },
    lobby: { id: "lobby-1", accountId: "acc1", name: "Lobby", slug: "lobby" },
    permissions: m.permissions,
  })),
}));
vi.mock("@secretlobby/auth", () => ({ getCsrfToken: vi.fn(async () => "csrf") }));
vi.mock("@secretlobby/auth/csrf", () => ({ csrfProtect: vi.fn(async () => undefined) }));
vi.mock("@secretlobby/email", () => ({ sendLobbyTeamInviteEmail: vi.fn() }));
vi.mock("@secretlobby/logger/server", () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn() }),
  formatError: (e: unknown) => e,
}));
vi.mock("@secretlobby/db", () => ({ prisma: m.prisma }));
vi.mock("~/models/mutations/team.server", () => m.mutations);
vi.mock("~/models/queries/team.server", () => ({}));

import { action } from "../_layout.lobby.team";

const NONE = {
  canViewLobby: false,
  canEditDesign: false,
  canEditSettings: false,
  canManageTeam: false,
  canManageContent: false,
};
const ALL = {
  canViewLobby: true,
  canEditDesign: true,
  canEditSettings: true,
  canManageTeam: true,
  canManageContent: true,
};
const ACCOUNT_ADMIN = { ...ALL, isOwner: true, isAccountAdmin: true, isAccountOwner: false };
const CO_OWNER = { ...ALL, isOwner: true, isAccountAdmin: false, isAccountOwner: false };
const TEAM_MANAGER = {
  ...NONE,
  canViewLobby: true,
  canManageTeam: true,
  isOwner: false,
  isAccountAdmin: false,
  isAccountOwner: false,
};

async function run(fields: Record<string, string>) {
  const req = new Request("http://console.test/lobby/lobby-1/team", {
    method: "POST",
    body: new URLSearchParams(fields),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await action({ request: req, params: { lobbyId: "lobby-1" } } as any)) as {
    error?: string;
    success?: string;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("role create/update/delete", () => {
  it.each([
    ["co-owner", CO_OWNER],
    ["team manager", TEAM_MANAGER],
  ])("is refused for a %s", async (_label, perms) => {
    m.permissions = perms;
    expect((await run({ intent: "create-role", name: "Boss", canEditSettings: "on" })).error).toBeTruthy();
    expect((await run({ intent: "update-role", roleId: "r1", name: "Boss" })).error).toBeTruthy();
    expect((await run({ intent: "delete-role", roleId: "r1" })).error).toBeTruthy();
    expect(m.mutations.createTeamRole).not.toHaveBeenCalled();
    expect(m.mutations.updateTeamRole).not.toHaveBeenCalled();
    expect(m.mutations.deleteTeamRole).not.toHaveBeenCalled();
  });

  it("is allowed for an account admin/owner", async () => {
    m.permissions = ACCOUNT_ADMIN;
    expect((await run({ intent: "create-role", name: "Boss" })).success).toBeTruthy();
    expect(m.mutations.createTeamRole).toHaveBeenCalled();
  });
});

describe("update-member-role", () => {
  it("blocks changing your own role", async () => {
    m.permissions = ACCOUNT_ADMIN;
    m.prisma.lobbyTeamMember.findFirst.mockResolvedValue({ userId: "actor", role: NONE });
    m.prisma.teamRole.findFirst.mockResolvedValue(ALL);
    const res = await run({ intent: "update-member-role", memberId: "m1", roleId: "r-all" });
    expect(res.error).toMatch(/own role/);
    expect(m.mutations.updateTeamMemberRole).not.toHaveBeenCalled();
  });

  it("blocks a team manager granting permissions they lack", async () => {
    m.permissions = TEAM_MANAGER;
    m.prisma.lobbyTeamMember.findFirst.mockResolvedValue({
      userId: "other",
      role: { ...NONE, canViewLobby: true },
    });
    m.prisma.teamRole.findFirst.mockResolvedValue(ALL);
    const res = await run({ intent: "update-member-role", memberId: "m2", roleId: "r-all" });
    expect(res.error).toBeTruthy();
    expect(m.mutations.updateTeamMemberRole).not.toHaveBeenCalled();
  });

  it("lets a team manager assign a role within their own permissions", async () => {
    m.permissions = TEAM_MANAGER;
    m.prisma.lobbyTeamMember.findFirst.mockResolvedValue({
      userId: "other",
      role: { ...NONE, canViewLobby: true },
    });
    m.prisma.teamRole.findFirst.mockResolvedValue({ ...NONE, canViewLobby: true, canManageTeam: true });
    const res = await run({ intent: "update-member-role", memberId: "m2", roleId: "r-mgr" });
    expect(res.success).toBeTruthy();
    expect(m.mutations.updateTeamMemberRole).toHaveBeenCalledWith("m2", "r-mgr", "lobby-1", "acc1");
  });
});

describe("add-member", () => {
  it("blocks a team manager inviting someone into a role above their own", async () => {
    m.permissions = TEAM_MANAGER;
    m.prisma.teamRole.findFirst.mockResolvedValue(ALL);
    const res = await run({ intent: "add-member", email: "new@example.com", roleId: "r-all" });
    expect(res.error).toBeTruthy();
    expect(m.mutations.inviteTeamMember).not.toHaveBeenCalled();
  });

  it("lets an account admin invite into any role", async () => {
    m.permissions = ACCOUNT_ADMIN;
    m.prisma.teamRole.findFirst.mockResolvedValue(ALL);
    const res = await run({ intent: "add-member", email: "new@example.com", roleId: "r-all" });
    expect(res.success).toBeTruthy();
  });
});
