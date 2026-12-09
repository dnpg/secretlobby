import { describe, expect, it } from "vitest";
import {
  canManageTeamRoles,
  checkMemberRoleChange,
  roleExceedsActor,
  type RolePermissionFlags,
  type TeamActorPermissions,
} from "../team-authz";

const none: RolePermissionFlags = {
  canViewLobby: false,
  canEditDesign: false,
  canEditSettings: false,
  canManageTeam: false,
  canManageContent: false,
};
const all: RolePermissionFlags = {
  canViewLobby: true,
  canEditDesign: true,
  canEditSettings: true,
  canManageTeam: true,
  canManageContent: true,
};

const accountAdmin: TeamActorPermissions = { ...all, isOwner: true, isAccountAdmin: true };
const coOwner: TeamActorPermissions = { ...all, isOwner: true, isAccountAdmin: false };
const teamManager: TeamActorPermissions = {
  ...none,
  canViewLobby: true,
  canManageTeam: true,
  isOwner: false,
  isAccountAdmin: false,
};

describe("canManageTeamRoles", () => {
  it("only account owners/admins may edit account-wide roles", () => {
    expect(canManageTeamRoles(accountAdmin)).toBe(true);
    expect(canManageTeamRoles(coOwner)).toBe(false);
    expect(canManageTeamRoles(teamManager)).toBe(false);
  });
});

describe("roleExceedsActor", () => {
  it("owners/admins hold everything", () => {
    expect(roleExceedsActor(all, accountAdmin)).toBe(false);
    expect(roleExceedsActor(all, coOwner)).toBe(false);
  });

  it("a team manager can't grant permissions they lack", () => {
    expect(roleExceedsActor({ ...none, canEditSettings: true }, teamManager)).toBe(true);
    expect(roleExceedsActor(all, teamManager)).toBe(true);
  });

  it("a team manager can grant a subset of their own permissions", () => {
    expect(roleExceedsActor({ ...none, canViewLobby: true }, teamManager)).toBe(false);
    expect(roleExceedsActor({ ...none, canViewLobby: true, canManageTeam: true }, teamManager)).toBe(false);
  });
});

describe("checkMemberRoleChange", () => {
  const viewer = { ...none, canViewLobby: true };

  it("blocks changing your own role, even for owners", () => {
    for (const actor of [accountAdmin, coOwner, teamManager]) {
      expect(
        checkMemberRoleChange({
          actorUserId: "u1",
          actor,
          targetUserId: "u1",
          targetCurrentRole: viewer,
          newRole: viewer,
        }),
      ).toBe("self");
    }
  });

  it("blocks a team manager from promoting someone above themselves", () => {
    expect(
      checkMemberRoleChange({
        actorUserId: "u1",
        actor: teamManager,
        targetUserId: "u2",
        targetCurrentRole: viewer,
        newRole: all,
      }),
    ).toBe("new_role_exceeds_actor");
  });

  it("blocks a team manager from re-roling someone who outranks them", () => {
    expect(
      checkMemberRoleChange({
        actorUserId: "u1",
        actor: teamManager,
        targetUserId: "u2",
        targetCurrentRole: all,
        newRole: viewer,
      }),
    ).toBe("current_role_exceeds_actor");
  });

  it("allows a team manager to assign an equal-or-lower role to someone else", () => {
    expect(
      checkMemberRoleChange({
        actorUserId: "u1",
        actor: teamManager,
        targetUserId: "u2",
        targetCurrentRole: viewer,
        newRole: { ...viewer, canManageTeam: true },
      }),
    ).toBeNull();
  });

  it("allows account admins to assign any role to others", () => {
    expect(
      checkMemberRoleChange({
        actorUserId: "u1",
        actor: accountAdmin,
        targetUserId: "u2",
        targetCurrentRole: all,
        newRole: all,
      }),
    ).toBeNull();
  });
});
