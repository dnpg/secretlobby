// Authorization rules for the lobby Team page that go beyond the route's
// `canManageTeam` gate. Pure functions so they can be unit-tested without a
// database; the route does the lookups and calls these.

/** The subset of LobbyPermissions these rules look at. */
export interface TeamActorPermissions {
  canViewLobby: boolean;
  canEditDesign: boolean;
  canEditSettings: boolean;
  canManageTeam: boolean;
  canManageContent: boolean;
  isOwner: boolean;
  isAccountAdmin: boolean;
}

export interface RolePermissionFlags {
  canViewLobby: boolean;
  canEditDesign: boolean;
  canEditSettings: boolean;
  canManageTeam: boolean;
  canManageContent: boolean;
}

export const ROLE_PERMISSION_KEYS = [
  "canViewLobby",
  "canEditDesign",
  "canEditSettings",
  "canManageTeam",
  "canManageContent",
] as const satisfies readonly (keyof RolePermissionFlags)[];

/**
 * TeamRole rows are account-wide: editing one changes what every member
 * holding it can do in every lobby of the account. So only an account
 * OWNER/ADMIN may create, edit or delete them — a lobby co-owner or a member
 * with `canManageTeam` on one lobby must not.
 */
export function canManageTeamRoles(actor: Pick<TeamActorPermissions, "isAccountAdmin">): boolean {
  return actor.isAccountAdmin === true;
}

/**
 * True when `role` grants something the actor does not hold. Actors with full
 * control of the lobby (account admin or lobby co-owner) hold everything, so
 * this is only ever true for plain team members.
 */
export function roleExceedsActor(
  role: RolePermissionFlags,
  actor: TeamActorPermissions,
): boolean {
  if (actor.isOwner || actor.isAccountAdmin) return false;
  return ROLE_PERMISSION_KEYS.some((key) => role[key] === true && actor[key] !== true);
}

export type MemberRoleChangeDenial =
  | "self"
  | "new_role_exceeds_actor"
  | "current_role_exceeds_actor"
  | null;

/**
 * Decide whether `actor` may move `target` to `newRole`.
 *
 *   - Nobody changes their own role here (a canManageTeam member could
 *     otherwise promote themselves to any role in the account).
 *   - A non-owner may not hand out a role with permissions they lack.
 *   - A non-owner may not re-role someone whose current role outranks theirs.
 */
export function checkMemberRoleChange(params: {
  actorUserId: string;
  actor: TeamActorPermissions;
  targetUserId: string;
  targetCurrentRole: RolePermissionFlags | null;
  newRole: RolePermissionFlags;
}): MemberRoleChangeDenial {
  const { actorUserId, actor, targetUserId, targetCurrentRole, newRole } = params;
  if (actorUserId === targetUserId) return "self";
  if (roleExceedsActor(newRole, actor)) return "new_role_exceeds_actor";
  if (targetCurrentRole && roleExceedsActor(targetCurrentRole, actor)) {
    return "current_role_exceeds_actor";
  }
  return null;
}
