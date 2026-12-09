import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/team.accept.$token";

export function meta() {
  return [{ title: "Accept Team Invite — Secret Lobby" }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getSession, getCsrfToken } = await import("@secretlobby/auth");
  const { prisma } = await import("@secretlobby/db");

  const token = params.token;
  const { session } = await getSession(request);
  const csrfToken = await getCsrfToken(request);
  const loggedIn = !!session.userId;

  if (!token) {
    return { status: "not_found" as const, csrfToken, loggedIn, currentPath: "" };
  }

  const invite = await prisma.lobbyTeamInvite.findUnique({
    where: { token },
    include: {
      lobby: { select: { id: true, name: true } },
      role: { select: { name: true } },
      invitedBy: { select: { name: true, email: true } },
    },
  });

  if (!invite) {
    return { status: "not_found" as const, csrfToken, loggedIn, currentPath: `/team/accept/${token}` };
  }

  // Lazily expire a stale invite the moment someone loads it.
  let status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED" = invite.status;
  if (status === "PENDING" && invite.expiresAt.getTime() < Date.now()) {
    await prisma.lobbyTeamInvite.update({ where: { id: invite.id }, data: { status: "EXPIRED" } });
    status = "EXPIRED";
  }

  const emailMatches =
    loggedIn && session.userEmail
      ? session.userEmail.trim().toLowerCase() === invite.email
      : false;

  return {
    status,
    csrfToken,
    loggedIn,
    emailMatches,
    currentUserEmail: session.userEmail ?? null,
    currentPath: `/team/accept/${token}`,
    invite: {
      email: invite.email,
      lobbyName: invite.lobby.name,
      roleName: invite.role?.name ?? "team member",
      isOwner: invite.isOwner,
      inviterName: invite.invitedBy?.name || invite.invitedBy?.email || "Someone",
    },
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  await csrfProtect(request);

  const { getSession } = await import("@secretlobby/auth");
  const { prisma } = await import("@secretlobby/db");
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:team-accept" });

  const token = params.token;
  if (!token) return { error: "Invalid invite link" };

  const { session } = await getSession(request);
  if (!session.userId || !session.userEmail) {
    return { error: "You must be logged in to accept this invite" };
  }
  const userId = session.userId;

  const invite = await prisma.lobbyTeamInvite.findUnique({ where: { token } });
  if (!invite) return { error: "Invite not found" };
  if (invite.status !== "PENDING") return { error: "This invite is no longer valid" };
  if (invite.expiresAt.getTime() < Date.now()) {
    await prisma.lobbyTeamInvite.update({ where: { id: invite.id }, data: { status: "EXPIRED" } });
    return { error: "This invite has expired" };
  }
  // A forwarded link must not be redeemable by anyone but the invited
  // address — case-insensitive since normalizeEmail lowercases on write.
  if (session.userEmail.trim().toLowerCase() !== invite.email) {
    return { error: `This invite is for ${invite.email}. Log in with that email to accept it.` };
  }
  if (!invite.roleId) {
    return { error: "This invite has no role assigned. Ask the lobby owner to re-send it." };
  }
  const roleId = invite.roleId;

  try {
    await prisma.$transaction(async (tx) => {
      // Deliberately NO AccountUser row. An account-level role is account
      // wide: resolveLobbyPermissions gives an account VIEWER canViewLobby on
      // EVERY lobby in the account (EDITOR even more), so joining the account
      // would turn an invite to one lobby into access to all of them — and
      // login (accounts are unordered) could pick the inviting account as the
      // session's current account. The LobbyTeamMember row below carries this person's
      // permissions for the invited lobby; resolveLobbyPermissions and
      // listVisibleLobbyIds both handle a team member with no AccountUser row
      // (the cross-account case). Every signup path provisions the user's own
      // account, so they still have somewhere to log in to. An existing
      // OWNER/ADMIN/EDITOR/VIEWER membership is left untouched.

      const existingMember = await tx.lobbyTeamMember.findUnique({
        where: { lobbyId_userId: { lobbyId: invite.lobbyId, userId } },
      });
      if (existingMember) {
        await tx.lobbyTeamMember.update({
          where: { id: existingMember.id },
          data: { roleId, isOwner: invite.isOwner },
        });
      } else {
        await tx.lobbyTeamMember.create({
          data: {
            lobbyId: invite.lobbyId,
            userId,
            roleId,
            isOwner: invite.isOwner,
            addedById: invite.invitedById,
          },
        });
      }

      await tx.lobbyTeamInvite.update({
        where: { id: invite.id },
        data: { status: "ACCEPTED", acceptedAt: new Date() },
      });
    });
  } catch (error) {
    logger.error({ error: formatError(error) }, "Failed to accept team invite");
    return { error: "Something went wrong accepting the invite. Please try again." };
  }

  return redirect(`/lobby/${invite.lobbyId}`);
}

const STATUS_MESSAGES: Record<string, string> = {
  ACCEPTED: "This invite has already been accepted.",
  REVOKED: "This invite has been revoked by the lobby owner.",
  EXPIRED: "This invite link has expired. Ask the lobby owner to send a new one.",
};

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0f0f0f] relative overflow-hidden px-4">
      <div className="w-full max-w-md py-8 relative z-10">
        <div className="animated-border rounded-2xl" style={{ "--animation-delay": "-3s" } as React.CSSProperties}>
          <div className="animated-border-content p-8 rounded-2xl">{children}</div>
        </div>
      </div>
    </div>
  );
}

export default function TeamAcceptPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  if (data.status === "not_found") {
    return (
      <Shell>
        <div className="text-center">
          <h1 className="text-xl font-bold text-white mb-3">Invite not found</h1>
          <p className="text-gray-400 mb-6">
            This invite link is invalid. Ask the lobby owner to send you a new one.
          </p>
          <a
            href="/login"
            className="inline-block py-3 px-6 bg-[#ed1b2f] text-white font-semibold rounded-lg hover:bg-[#d4192a] transition cursor-pointer"
          >
            Go to Login
          </a>
        </div>
      </Shell>
    );
  }

  if (data.status !== "PENDING") {
    return (
      <Shell>
        <div className="text-center">
          <h1 className="text-xl font-bold text-white mb-3">Invite unavailable</h1>
          <p className="text-gray-400 mb-6">
            {STATUS_MESSAGES[data.status] || "This invite can no longer be used."}
          </p>
          <a
            href="/login"
            className="inline-block py-3 px-6 bg-[#ed1b2f] text-white font-semibold rounded-lg hover:bg-[#d4192a] transition cursor-pointer"
          >
            Go to Login
          </a>
        </div>
      </Shell>
    );
  }

  const invite = data.invite!;

  return (
    <Shell>
      <div className="text-center mb-6">
        <h1 className="text-xl font-bold text-white mb-2">You're invited</h1>
        <p className="text-gray-400">
          <span className="font-medium text-white">{invite.inviterName}</span> invited{" "}
          <span className="font-medium text-white">{invite.email}</span> to join{" "}
          <span className="font-medium text-white">{invite.lobbyName}</span> as a{" "}
          <span className="font-medium text-white">
            {invite.isOwner ? "co-owner" : invite.roleName}
          </span>
          .
        </p>
      </div>

      {actionData?.error && (
        <div className="mb-4 text-red-400 bg-red-500/10 border border-red-700 py-3 px-4 rounded-lg text-sm">
          {actionData.error}
        </div>
      )}

      {!data.loggedIn && (
        <div className="space-y-3">
          <a
            href={`/login?redirectTo=${encodeURIComponent(data.currentPath)}`}
            className="block text-center py-3 px-6 bg-[#ed1b2f] text-white font-semibold rounded-lg hover:bg-[#d4192a] transition cursor-pointer"
          >
            Log in to accept
          </a>
          <a
            href={`/signup?redirectTo=${encodeURIComponent(data.currentPath)}&email=${encodeURIComponent(invite.email)}`}
            className="block text-center py-3 px-6 border border-gray-700 text-white font-medium rounded-lg hover:bg-white/5 transition cursor-pointer"
          >
            Create an account
          </a>
        </div>
      )}

      {data.loggedIn && !data.emailMatches && (
        <div className="text-center space-y-3">
          <p className="text-sm text-gray-400">
            You're logged in as <span className="text-white">{data.currentUserEmail}</span>, but
            this invite is for <span className="text-white">{invite.email}</span>. Log out and
            sign in with that email to accept it.
          </p>
          <a
            href="/logout"
            className="inline-block py-3 px-6 border border-gray-700 text-white font-medium rounded-lg hover:bg-white/5 transition cursor-pointer"
          >
            Log out
          </a>
        </div>
      )}

      {data.loggedIn && data.emailMatches && (
        <Form method="post">
          <input type="hidden" name="_csrf" value={data.csrfToken} />
          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 px-6 bg-[#ed1b2f] text-white font-semibold rounded-lg hover:bg-[#d4192a] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? "Accepting..." : "Accept invite"}
          </button>
        </Form>
      )}
    </Shell>
  );
}
