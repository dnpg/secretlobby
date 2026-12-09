import { useState, useEffect, useMemo } from "react";
import { Form, useLoaderData, useActionData, useNavigation } from "react-router";
import type { Route } from "./+types/_layout.lobby.team";
import type { ColumnDef } from "@tanstack/react-table";
import { cn } from "@secretlobby/ui";
import { toast } from "sonner";
import { DataTable, createDateColumn } from "@secretlobby/data-table";

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Team — Admin` }];
}

const PERMISSION_LABELS: Record<string, string> = {
  canViewLobby: "View lobby",
  canEditDesign: "Edit design",
  canEditSettings: "Edit settings",
  canManageTeam: "Manage team members",
  canManageContent: "Manage content",
};
const PERMISSION_KEYS = Object.keys(PERMISSION_LABELS);

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getCsrfToken } = await import("@secretlobby/auth");
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { getTeamRoles, getTeamMembers, getTeamInvites } = await import("~/models/queries/team.server");

  const { lobbyId } = params;
  const { session, lobby, permissions } = await requireLobbyPermission(
    request,
    lobbyId,
    "canManageTeam",
    "/lobbies",
  );

  const [roles, members, invites, csrfToken] = await Promise.all([
    getTeamRoles(lobby.accountId),
    getTeamMembers(lobby.id),
    getTeamInvites(lobby.id),
    getCsrfToken(request),
  ]);

  return {
    lobby: { id: lobby.id, name: lobby.name },
    roles,
    members,
    invites,
    currentUserId: session.userId,
    canManageOwners: permissions.isOwner,
    canManageRoles: permissions.isAccountAdmin,
    csrfToken,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { sendLobbyTeamInviteEmail } = await import("@secretlobby/email");
  const {
    createTeamRole,
    updateTeamRole,
    deleteTeamRole,
    inviteTeamMember,
    updateTeamMemberRole,
    removeTeamMember,
    revokeTeamInvite,
    resendTeamInvite,
    setTeamMemberOwner,
  } = await import("~/models/mutations/team.server");
  const { createLogger, formatError } = await import("@secretlobby/logger/server");
  const { canManageTeamRoles, roleExceedsActor, checkMemberRoleChange } = await import(
    "~/lib/team-authz"
  );
  const { prisma } = await import("@secretlobby/db");

  const logger = createLogger({ service: "console:team" });

  await csrfProtect(request);

  const { lobbyId } = params;
  const { session, lobby, permissions } = await requireLobbyPermission(
    request,
    lobbyId,
    "canManageTeam",
    "/lobbies",
  );

  const accountId = lobby.accountId;
  const userId = session.userId!;

  const formData = await request.formData();
  const intent = formData.get("intent");

  // TeamRole rows are account-wide, so editing them needs account-level
  // authority, not just canManageTeam on this one lobby.
  if (
    (intent === "create-role" || intent === "update-role" || intent === "delete-role") &&
    !canManageTeamRoles(permissions)
  ) {
    return { error: "Only an account owner or admin can create, edit or delete roles" };
  }

  const rolePermissionSelect = {
    canViewLobby: true,
    canEditDesign: true,
    canEditSettings: true,
    canManageTeam: true,
    canManageContent: true,
  } as const;

  const authUrl = process.env.AUTH_URL || "http://localhost:3001";

  try {
    switch (intent) {
      case "create-role": {
        const name = (formData.get("name") as string || "").trim();
        if (!name) return { error: "Role name is required" };
        const data = {
          name,
          canViewLobby: formData.get("canViewLobby") === "on",
          canEditDesign: formData.get("canEditDesign") === "on",
          canEditSettings: formData.get("canEditSettings") === "on",
          canManageTeam: formData.get("canManageTeam") === "on",
          canManageContent: formData.get("canManageContent") === "on",
        };
        const result = await createTeamRole(accountId, data);
        if (!result.ok) {
          if (result.error === "duplicate_name") return { error: "A role with that name already exists" };
          return { error: "Failed to create role" };
        }
        return { success: "Role created" };
      }

      case "update-role": {
        const roleId = formData.get("roleId") as string;
        if (!roleId) return { error: "Role ID required" };
        const name = (formData.get("name") as string || "").trim();
        if (!name) return { error: "Role name is required" };
        const data = {
          name,
          canViewLobby: formData.get("canViewLobby") === "on",
          canEditDesign: formData.get("canEditDesign") === "on",
          canEditSettings: formData.get("canEditSettings") === "on",
          canManageTeam: formData.get("canManageTeam") === "on",
          canManageContent: formData.get("canManageContent") === "on",
        };
        const result = await updateTeamRole(roleId, accountId, data);
        if (!result.ok) {
          if (result.error === "duplicate_name") return { error: "A role with that name already exists" };
          if (result.error === "not_found") return { error: "Role not found" };
          return { error: "Failed to update role" };
        }
        return { success: "Role updated" };
      }

      case "delete-role": {
        const roleId = formData.get("roleId") as string;
        if (!roleId) return { error: "Role ID required" };
        const result = await deleteTeamRole(roleId, accountId);
        if (!result.ok) {
          if (result.error === "has_members") return { error: "Cannot delete a role that has members assigned. Reassign them first." };
          if (result.error === "not_found") return { error: "Role not found" };
          return { error: "Failed to delete role" };
        }
        return { success: "Role deleted" };
      }

      case "add-member": {
        const email = (formData.get("email") as string || "").trim();
        const roleId = formData.get("roleId") as string;
        // Only someone who already has full control of this lobby may hand
        // out co-owner status — the checkbox is hidden client-side for
        // everyone else, but a raw form post is untrusted.
        const isOwner = permissions.isOwner && formData.get("isOwner") === "on";
        if (!email) return { error: "Email is required" };
        if (!roleId) return { error: "Please select a role" };

        const inviteRole = await prisma.teamRole.findFirst({
          where: { id: roleId, accountId },
          select: rolePermissionSelect,
        });
        if (!inviteRole) return { error: "Selected role not found" };
        if (roleExceedsActor(inviteRole, permissions)) {
          return { error: "You can't assign a role with permissions you don't have" };
        }

        const result = await inviteTeamMember({
          lobbyId: lobby.id,
          accountId,
          email,
          roleId,
          isOwner,
          invitedById: userId,
        });
        if (!result.ok) {
          if (result.error === "already_member") return { error: "That user is already a team member for this lobby" };
          if (result.error === "role_not_found") return { error: "Selected role not found" };
          return { error: "Failed to add member" };
        }

        if (result.kind === "added") {
          return { success: "Team member added" };
        }

        // kind === "invited" — they don't have an account on this
        // account yet, so send them a link instead of adding them directly.
        try {
          const acceptUrl = `${authUrl}/team/accept/${result.token}`;
          await sendLobbyTeamInviteEmail({
            to: result.email,
            lobbyName: lobby.name,
            inviterName: session.userName || session.userEmail || "A teammate",
            roleName: result.roleName,
            acceptUrl,
            expiresAt: result.expiresAt,
          });
        } catch (err) {
          logger.error({ error: formatError(err), email: result.email, lobbyId: lobby.id }, "Failed to send team invite email");
          return { error: `Invite created for ${result.email}, but the email failed to send. Use Resend to try again.` };
        }
        return { success: `Invitation sent to ${result.email}` };
      }

      case "resend-invite": {
        const inviteId = formData.get("inviteId") as string;
        if (!inviteId) return { error: "Invite ID required" };
        const result = await resendTeamInvite(inviteId, lobby.id);
        if (!result.ok) {
          if (result.error === "cooldown") return { error: "This invite was sent recently. Please wait before resending." };
          return { error: "Invite not found" };
        }
        try {
          const acceptUrl = `${authUrl}/team/accept/${result.token}`;
          await sendLobbyTeamInviteEmail({
            to: result.email,
            lobbyName: lobby.name,
            inviterName: session.userName || session.userEmail || "A teammate",
            roleName: result.roleName || "team member",
            acceptUrl,
            expiresAt: result.expiresAt,
          });
        } catch (err) {
          logger.error({ error: formatError(err), email: result.email, lobbyId: lobby.id }, "Failed to resend team invite email");
          return { error: "Failed to send invite email" };
        }
        return { success: `Sent a fresh invite to ${result.email}` };
      }

      case "revoke-invite": {
        const inviteId = formData.get("inviteId") as string;
        if (!inviteId) return { error: "Invite ID required" };
        const result = await revokeTeamInvite(inviteId, lobby.id);
        if (!result.ok) return { error: "Invite not found" };
        return { success: "Invite revoked" };
      }

      case "update-member-role": {
        const memberId = formData.get("memberId") as string;
        const roleId = formData.get("roleId") as string;
        if (!memberId || !roleId) return { error: "Missing member or role" };

        const [targetMember, newRole] = await Promise.all([
          prisma.lobbyTeamMember.findFirst({
            where: { id: memberId, lobbyId: lobby.id },
            select: { userId: true, role: { select: rolePermissionSelect } },
          }),
          prisma.teamRole.findFirst({
            where: { id: roleId, accountId },
            select: rolePermissionSelect,
          }),
        ]);
        if (!targetMember) return { error: "Team member not found" };
        if (!newRole) return { error: "Selected role not found" };
        const denial = checkMemberRoleChange({
          actorUserId: userId,
          actor: permissions,
          targetUserId: targetMember.userId,
          targetCurrentRole: targetMember.role,
          newRole,
        });
        if (denial === "self") return { error: "You can't change your own role" };
        if (denial === "new_role_exceeds_actor") {
          return { error: "You can't assign a role with permissions you don't have" };
        }
        if (denial === "current_role_exceeds_actor") {
          return { error: "You can't change the role of someone with permissions you don't have" };
        }

        const result = await updateTeamMemberRole(memberId, roleId, lobby.id, accountId);
        if (!result.ok) {
          if (result.error === "role_not_found") return { error: "Selected role not found" };
          return { error: "Team member not found" };
        }
        return { success: "Member role updated" };
      }

      case "set-owner": {
        if (!permissions.isOwner) {
          return { error: "Only an owner of this lobby can promote or demote co-owners" };
        }
        const memberId = formData.get("memberId") as string;
        const isOwner = formData.get("isOwner") === "on";
        if (!memberId) return { error: "Member ID required" };
        const result = await setTeamMemberOwner(memberId, lobby.id, isOwner);
        if (!result.ok) return { error: "Team member not found" };
        return { success: isOwner ? "Member promoted to co-owner" : "Co-owner status removed" };
      }

      case "remove-member": {
        const memberId = formData.get("memberId") as string;
        if (!memberId) return { error: "Member ID required" };
        const target = await prisma.lobbyTeamMember.findFirst({
          where: { id: memberId, lobbyId: lobby.id },
          select: { isOwner: true },
        });
        if (target?.isOwner && !permissions.isOwner) {
          return { error: "Only an owner of this lobby can remove a co-owner" };
        }
        const result = await removeTeamMember(memberId, lobby.id);
        if (!result.ok) return { error: "Team member not found" };
        return { success: "Team member removed" };
      }

      default:
        return { error: "Invalid action" };
    }
  } catch (error) {
    logger.error({ error: formatError(error) }, "Team action error");
    return { error: "Operation failed" };
  }
}

interface MemberRow {
  id: string;
  isOwner: boolean;
  user: { id: string; name: string | null; firstName: string | null; email: string };
  role: { id: string; name: string };
  addedBy: { name: string | null; email: string } | null;
  addedAt: Date | string;
}

interface InviteRow {
  id: string;
  email: string;
  isOwner: boolean;
  expiresAt: Date | string;
  updatedAt: Date | string;
  role: { id: string; name: string } | null;
  invitedBy: { name: string | null; email: string } | null;
}

function MemberActionsCell({
  member,
  roles,
  csrfToken,
  canManageOwners,
  isSelf,
}: {
  member: MemberRow;
  roles: { id: string; name: string }[];
  csrfToken: string;
  canManageOwners: boolean;
  /** Your own row — the server refuses self role changes, so hide the control. */
  isSelf: boolean;
}) {
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";
  const [editingRole, setEditingRole] = useState(false);

  return (
    <div className="flex items-center justify-end gap-2">
      {editingRole ? (
        <Form method="post" className="flex items-center gap-2">
          <input type="hidden" name="_csrf" value={csrfToken} />
          <input type="hidden" name="intent" value="update-member-role" />
          <input type="hidden" name="memberId" value={member.id} />
          <select
            name="roleId"
            defaultValue={member.role.id}
            className="input text-xs py-1 cursor-pointer"
          >
            {roles.map((r) => (
              <option key={r.id} value={r.id}>{r.name}</option>
            ))}
          </select>
          <button
            type="submit"
            disabled={isSubmitting}
            className="px-2 py-1 text-xs btn-primary rounded transition cursor-pointer"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setEditingRole(false)}
            className="px-2 py-1 text-xs text-theme-muted hover:text-theme-primary cursor-pointer"
          >
            Cancel
          </button>
        </Form>
      ) : (
        <>
          {canManageOwners && (
            <Form method="post">
              <input type="hidden" name="_csrf" value={csrfToken} />
              <input type="hidden" name="intent" value="set-owner" />
              <input type="hidden" name="memberId" value={member.id} />
              <input type="hidden" name="isOwner" value={member.isOwner ? "" : "on"} />
              <button
                type="submit"
                disabled={isSubmitting}
                className={cn(
                  "px-2 py-1 text-xs rounded transition border",
                  member.isOwner
                    ? "border-theme text-theme-secondary hover:text-theme-primary"
                    : "border-(--color-brand-red)/30 text-(--color-brand-red) hover:bg-(--color-brand-red-muted)",
                  isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
                )}
              >
                {member.isOwner ? "Remove Co-owner" : "Make Co-owner"}
              </button>
            </Form>
          )}
          {!isSelf && (
            <button
              type="button"
              onClick={() => setEditingRole(true)}
              className="px-2 py-1 text-xs btn-secondary rounded transition cursor-pointer"
            >
              Change Role
            </button>
          )}
          <Form method="post">
            <input type="hidden" name="_csrf" value={csrfToken} />
            <input type="hidden" name="intent" value="remove-member" />
            <input type="hidden" name="memberId" value={member.id} />
            <button
              type="submit"
              disabled={isSubmitting || (member.isOwner && !canManageOwners)}
              title={member.isOwner && !canManageOwners ? "Only an owner can remove a co-owner" : undefined}
              className={cn(
                "px-2 py-1 text-xs rounded transition border border-red-500/30 text-red-500 hover:bg-red-500/10",
                isSubmitting || (member.isOwner && !canManageOwners) ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
              )}
            >
              Remove
            </button>
          </Form>
        </>
      )}
    </div>
  );
}

function InviteRowActions({ invite, csrfToken }: { invite: InviteRow; csrfToken: string }) {
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const cooldownEnd = new Date(invite.updatedAt).getTime() + 5 * 60 * 1000;
  const onCooldown = cooldownEnd > Date.now();

  return (
    <div className="flex items-center justify-end gap-2">
      <Form method="post">
        <input type="hidden" name="_csrf" value={csrfToken} />
        <input type="hidden" name="intent" value="resend-invite" />
        <input type="hidden" name="inviteId" value={invite.id} />
        <button
          type="submit"
          disabled={isSubmitting || onCooldown}
          title={onCooldown ? "Sent recently — please wait before resending" : "Resend invite email"}
          className="px-2 py-1 text-xs btn-secondary rounded transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Resend
        </button>
      </Form>
      <Form method="post">
        <input type="hidden" name="_csrf" value={csrfToken} />
        <input type="hidden" name="intent" value="revoke-invite" />
        <input type="hidden" name="inviteId" value={invite.id} />
        <button
          type="submit"
          disabled={isSubmitting}
          className={cn(
            "px-2 py-1 text-xs rounded transition border border-red-500/30 text-red-500 hover:bg-red-500/10",
            isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
          )}
        >
          Revoke
        </button>
      </Form>
    </div>
  );
}

export default function LobbyTeamPage() {
  const { lobby, roles, members, invites, csrfToken, canManageOwners, canManageRoles, currentUserId } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const [showCreateRole, setShowCreateRole] = useState(false);
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [showAddMember, setShowAddMember] = useState(false);

  useEffect(() => {
    if (actionData?.success) {
      toast.success(actionData.success);
      setShowCreateRole(false);
      setEditingRoleId(null);
      setShowAddMember(false);
    }
    if (actionData?.error) {
      toast.error(actionData.error);
    }
  }, [actionData]);

  const memberColumns = useMemo<ColumnDef<MemberRow, any>[]>(
    () => [
      {
        accessorKey: "user",
        header: "User",
        enableGlobalFilter: true,
        accessorFn: (row) => row.user.email,
        cell: ({ row }) => {
          const user = row.original.user;
          return (
            <div>
              <div className="font-medium flex items-center gap-2">
                {user.name || user.firstName || "—"}
                {row.original.isOwner && (
                  <span className="px-2 py-0.5 text-[10px] uppercase tracking-wide rounded-full bg-(--color-brand-red-muted) text-(--color-brand-red)">
                    Owner
                  </span>
                )}
              </div>
              <div className="text-xs text-theme-muted">{user.email}</div>
            </div>
          );
        },
      },
      {
        accessorKey: "role",
        header: "Role",
        accessorFn: (row) => row.role.name,
        cell: ({ row }) => (
          <span className="px-2 py-1 text-xs rounded-full bg-(--color-brand-red-muted) text-(--color-brand-red)">
            {row.original.role.name}
          </span>
        ),
      },
      {
        accessorKey: "addedBy",
        header: "Added By",
        enableSorting: false,
        cell: ({ row }) => {
          const addedBy = row.original.addedBy;
          return (
            <span className="text-xs text-theme-muted">
              {addedBy?.name || addedBy?.email || "—"}
            </span>
          );
        },
      },
      createDateColumn<MemberRow>("addedAt", "Added", { sortable: true }),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => (
          <MemberActionsCell
            member={row.original}
            roles={roles.map((r) => ({ id: r.id, name: r.name }))}
            csrfToken={csrfToken}
            canManageOwners={canManageOwners}
            isSelf={row.original.user.id === currentUserId}
          />
        ),
      },
    ],
    [roles, csrfToken, canManageOwners, currentUserId],
  );

  return (
    <div className="space-y-8">
      {/* Roles Section (unchanged — too small for DataTable) */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-semibold">Team Roles</h2>
            <p className="text-sm text-theme-secondary mt-1">
              Define roles with specific permissions for this account.
            </p>
          </div>
          {canManageRoles && (
            <button
              type="button"
              onClick={() => { setShowCreateRole(!showCreateRole); setEditingRoleId(null); }}
              className="px-4 py-2 text-sm font-medium rounded-lg btn-primary transition cursor-pointer"
            >
              Create Role
            </button>
          )}
        </div>

        {canManageRoles && showCreateRole && (
          <div className="card p-5 mb-4">
            <RoleForm
              intent="create-role"
              isSubmitting={isSubmitting}
              onCancel={() => setShowCreateRole(false)}
              csrfToken={csrfToken}
            />
          </div>
        )}

        {roles.length === 0 && !showCreateRole ? (
          <div className="card p-8 text-center text-sm text-theme-muted">
            No roles defined yet. Create one to get started.
          </div>
        ) : (
          <div className="space-y-3">
            {roles.map((role) => (
              <div key={role.id} className="card p-5">
                {canManageRoles && editingRoleId === role.id ? (
                  <RoleForm
                    intent="update-role"
                    roleId={role.id}
                    defaultValues={{
                      name: role.name,
                      canViewLobby: role.canViewLobby,
                      canEditDesign: role.canEditDesign,
                      canEditSettings: role.canEditSettings,
                      canManageTeam: role.canManageTeam,
                      canManageContent: role.canManageContent,
                    }}
                    isSubmitting={isSubmitting}
                    onCancel={() => setEditingRoleId(null)}
                    csrfToken={csrfToken}
                  />
                ) : (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{role.name}</span>
                        <span className="px-2 py-1 text-xs rounded-full bg-theme-tertiary text-theme-secondary">
                          {role._count.members} member{role._count.members !== 1 ? "s" : ""}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {PERMISSION_KEYS.map((key) => (
                          <span
                            key={key}
                            className={cn(
                              "px-2 py-1 text-xs rounded-full",
                              (role as Record<string, unknown>)[key]
                                ? "bg-green-500/10 text-green-500"
                                : "bg-theme-tertiary text-theme-muted"
                            )}
                          >
                            {PERMISSION_LABELS[key]}
                          </span>
                        ))}
                      </div>
                    </div>
                    {canManageRoles && (
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => { setEditingRoleId(role.id); setShowCreateRole(false); }}
                        className="px-3 py-1.5 text-xs btn-secondary rounded-lg transition cursor-pointer"
                      >
                        Edit
                      </button>
                      <Form method="post">
                        <input type="hidden" name="_csrf" value={csrfToken} />
                        <input type="hidden" name="intent" value="delete-role" />
                        <input type="hidden" name="roleId" value={role.id} />
                        <button
                          type="submit"
                          disabled={isSubmitting || role._count.members > 0}
                          className={cn(
                            "px-3 py-1.5 text-xs rounded-lg transition border border-red-500/30 text-red-500 hover:bg-red-500/10",
                            isSubmitting || role._count.members > 0
                              ? "opacity-50 cursor-not-allowed"
                              : "cursor-pointer"
                          )}
                          title={role._count.members > 0 ? "Reassign members before deleting" : "Delete role"}
                        >
                          Delete
                        </button>
                      </Form>
                    </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Members Section — uses DataTable */}
      <section>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-semibold">Team Members</h2>
            <p className="text-sm text-theme-secondary mt-1">
              People with access to manage <span className="font-medium">{lobby.name}</span>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAddMember(!showAddMember)}
            disabled={roles.length === 0}
            className={cn(
              "px-4 py-2 text-sm font-medium rounded-lg btn-primary transition",
              roles.length === 0 ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
            )}
            title={roles.length === 0 ? "Create a role first" : undefined}
          >
            Add Member
          </button>
        </div>

        {showAddMember && (
          <div className="card p-5 mb-4">
            <Form method="post" className="space-y-4">
              <input type="hidden" name="_csrf" value={csrfToken} />
              <input type="hidden" name="intent" value="add-member" />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="member-email" className="block text-sm font-medium mb-1">Email</label>
                  <input
                    id="member-email"
                    name="email"
                    type="email"
                    required
                    placeholder="user@example.com"
                    className="input w-full"
                  />
                  <p className="text-xs text-theme-muted mt-1">
                    If they don't have an account yet, we'll email them an invite link.
                  </p>
                </div>
                <div>
                  <label htmlFor="member-role" className="block text-sm font-medium mb-1">Role</label>
                  <select
                    id="member-role"
                    name="roleId"
                    required
                    className="input w-full cursor-pointer"
                  >
                    <option value="">Select a role</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>{r.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              {canManageOwners && (
                <label className="flex items-center gap-2 cursor-pointer text-sm">
                  <input type="checkbox" name="isOwner" className="rounded border-theme accent-[var(--color-brand-red)]" />
                  Make this person a co-owner (full control of this lobby)
                </label>
              )}
              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={cn(
                    "px-4 py-2 text-sm font-medium rounded-lg btn-primary transition",
                    isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                  )}
                >
                  {isSubmitting ? "Adding..." : "Add Member"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddMember(false)}
                  className="px-4 py-2 text-sm btn-secondary rounded-lg transition cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </Form>
          </div>
        )}

        <DataTable<MemberRow, unknown>
          columns={memberColumns}
          data={members as MemberRow[]}
          isServerSide={false}
          searchPlaceholder="Search members..."
          emptyMessage={
            roles.length === 0
              ? "No team members yet. Create a role first, then add members."
              : "No team members yet. Click \"Add Member\" to invite someone."
          }
        />
      </section>

      {/* Pending Invites */}
      {invites.length > 0 && (
        <section>
          <div className="mb-4">
            <h2 className="text-xl font-semibold">Pending Invites</h2>
            <p className="text-sm text-theme-secondary mt-1">
              Invited people who haven't accepted yet.
            </p>
          </div>
          <div className="space-y-3">
            {(invites as InviteRow[]).map((invite) => (
              <div key={invite.id} className="card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="font-medium flex items-center gap-2">
                    {invite.email}
                    {invite.isOwner && (
                      <span className="px-2 py-0.5 text-[10px] uppercase tracking-wide rounded-full bg-(--color-brand-red-muted) text-(--color-brand-red)">
                        Co-owner
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-theme-muted">
                    {invite.role?.name || "—"} · invited by {invite.invitedBy?.name || invite.invitedBy?.email || "—"} · expires{" "}
                    {new Date(invite.expiresAt).toLocaleDateString()}
                  </div>
                </div>
                <InviteRowActions invite={invite} csrfToken={csrfToken} />
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

interface RoleFormProps {
  intent: "create-role" | "update-role";
  roleId?: string;
  defaultValues?: {
    name: string;
    canViewLobby: boolean;
    canEditDesign: boolean;
    canEditSettings: boolean;
    canManageTeam: boolean;
    canManageContent: boolean;
  };
  isSubmitting: boolean;
  onCancel: () => void;
  csrfToken: string;
}

function RoleForm({ intent, roleId, defaultValues, isSubmitting, onCancel, csrfToken }: RoleFormProps) {
  return (
    <Form method="post" className="space-y-4">
      <input type="hidden" name="_csrf" value={csrfToken} />
      <input type="hidden" name="intent" value={intent} />
      {roleId && <input type="hidden" name="roleId" value={roleId} />}

      <div>
        <label htmlFor={`role-name-${roleId || "new"}`} className="block text-sm font-medium mb-1">
          Role Name
        </label>
        <input
          id={`role-name-${roleId || "new"}`}
          name="name"
          type="text"
          required
          defaultValue={defaultValues?.name || ""}
          placeholder="e.g., Manager, Content Editor"
          className="input w-full max-w-sm"
        />
      </div>

      <div>
        <span className="block text-sm font-medium mb-2">Permissions</span>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {PERMISSION_KEYS.map((key) => (
            <label key={key} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                name={key}
                defaultChecked={
                  defaultValues
                    ? (defaultValues as unknown as Record<string, boolean>)[key]
                    : key === "canViewLobby"
                }
                className="rounded border-theme accent-[var(--color-brand-red)]"
              />
              <span className="text-sm">{PERMISSION_LABELS[key]}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={isSubmitting}
          className={cn(
            "px-4 py-2 text-sm font-medium rounded-lg btn-primary transition",
            isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
          )}
        >
          {isSubmitting ? "Saving..." : intent === "create-role" ? "Create Role" : "Save Changes"}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm btn-secondary rounded-lg transition cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </Form>
  );
}
