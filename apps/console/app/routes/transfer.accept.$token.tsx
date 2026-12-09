import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/transfer.accept.$token";

export function meta() {
  return [{ title: "Accept Lobby Transfer — Secret Lobby" }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getSession, getCsrfToken } = await import("@secretlobby/auth");
  const { getLobbyTransferByToken, listOwnedAccounts } = await import(
    "~/models/queries/lobby-transfer.server"
  );

  const token = params.token;
  const { session } = await getSession(request);
  const csrfToken = await getCsrfToken(request);
  const loggedIn = !!session.userId;

  if (!token) {
    return { status: "not_found" as const, csrfToken, loggedIn, currentPath: "", ownedAccounts: [] };
  }

  const transfer = await getLobbyTransferByToken(token);
  if (!transfer) {
    return {
      status: "not_found" as const,
      csrfToken,
      loggedIn,
      currentPath: `/transfer/accept/${token}`,
      ownedAccounts: [],
    };
  }

  let status = transfer.status;
  if (status === "PENDING" && transfer.expiresAt.getTime() < Date.now()) {
    const { prisma } = await import("@secretlobby/db");
    await prisma.lobbyTransfer.update({ where: { id: transfer.id }, data: { status: "EXPIRED" } });
    status = "EXPIRED";
  }

  const { emailsMatch } = await import("~/lib/email-match");
  const emailMatches = loggedIn && emailsMatch(session.userEmail, transfer.toEmail);
  const ownedAccounts =
    loggedIn && emailMatches && session.userId ? await listOwnedAccounts(session.userId) : [];

  return {
    status,
    csrfToken,
    loggedIn,
    emailMatches,
    currentUserEmail: session.userEmail ?? null,
    currentPath: `/transfer/accept/${token}`,
    ownedAccounts,
    transfer: {
      lobbyName: transfer.lobby.name,
      fromAccountName: transfer.fromAccount.name,
      toEmail: transfer.toEmail,
      requestedByName: transfer.requestedBy?.name || transfer.requestedBy?.email || "Someone",
    },
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  await csrfProtect(request);

  const { getSession } = await import("@secretlobby/auth");
  const { sendLobbyTransferAcceptedEmail } = await import("@secretlobby/email");
  const { acceptLobbyTransfer, declineLobbyTransferByToken } = await import(
    "~/models/mutations/lobby-transfer.server"
  );
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:transfer-accept" });

  const token = params.token;
  if (!token) return { error: "Invalid transfer link" };

  const { session } = await getSession(request);
  if (!session.userId || !session.userEmail) {
    return { error: "You must be logged in to respond to this transfer" };
  }

  // A forwarded link must not be usable by anyone but the recipient: both
  // accepting and declining require the logged-in email to equal toEmail.
  const { getLobbyTransferByToken } = await import("~/models/queries/lobby-transfer.server");
  const { emailsMatch } = await import("~/lib/email-match");
  const transfer = await getLobbyTransferByToken(token);
  if (!transfer) return { error: "Transfer not found" };
  if (!emailsMatch(session.userEmail, transfer.toEmail)) {
    return {
      error: `This transfer is for ${transfer.toEmail}. Log in with that email to respond to it.`,
    };
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  try {
    if (intent === "decline-transfer") {
      const result = await declineLobbyTransferByToken(token);
      if (!result.ok) return { error: "Transfer not found" };
      return { success: "Transfer declined" };
    }

    if (intent === "accept-transfer") {
      const targetAccountId = formData.get("targetAccountId") as string;
      if (!targetAccountId) return { error: "Choose an account to receive this lobby" };

      const result = await acceptLobbyTransfer(token, session.userId, targetAccountId);
      if (!result.ok) {
        if (result.error === "limit_reached") {
          return { error: result.message || "The destination account is at its plan limit." };
        }
        if (result.error === "not_owner") return { error: "You must be an owner of the destination account" };
        if (result.error === "expired") return { error: "This transfer has expired" };
        if (result.error === "not_pending") return { error: "This transfer is no longer pending" };
        return { error: "Transfer not found" };
      }

      if (result.requestedByEmail) {
        try {
          await sendLobbyTransferAcceptedEmail({
            to: result.requestedByEmail,
            lobbyName: result.lobbyName,
            toAccountName: result.toAccountName,
          });
        } catch (err) {
          logger.error(
            { error: formatError(err), lobbyId: result.lobbyId },
            "Failed to send transfer accepted email",
          );
        }
      }

      return redirect(`/lobby/${result.lobbyId}`);
    }

    return { error: "Invalid action" };
  } catch (error) {
    logger.error({ error: formatError(error) }, "Transfer accept action error");
    return { error: "Operation failed" };
  }
}

const STATUS_MESSAGES: Record<string, string> = {
  ACCEPTED: "This transfer has already been accepted.",
  DECLINED: "This transfer was declined.",
  CANCELLED: "This transfer was cancelled by the sending account.",
  EXPIRED: "This transfer link has expired.",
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

export default function TransferAcceptPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  if (data.status === "not_found") {
    return (
      <Shell>
        <div className="text-center">
          <h1 className="text-xl font-bold text-white mb-3">Transfer not found</h1>
          <p className="text-gray-400 mb-6">
            This transfer link is invalid. Ask the sender to start a new transfer.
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
          <h1 className="text-xl font-bold text-white mb-3">Transfer unavailable</h1>
          <p className="text-gray-400 mb-6">
            {STATUS_MESSAGES[data.status] || "This transfer can no longer be used."}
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

  const transfer = data.transfer!;

  return (
    <Shell>
      <div className="text-center mb-6">
        <h1 className="text-xl font-bold text-white mb-2">Lobby transfer</h1>
        <p className="text-gray-400">
          <span className="font-medium text-white">{transfer.fromAccountName}</span> wants to
          transfer <span className="font-medium text-white">{transfer.lobbyName}</span> to your
          account.
        </p>
      </div>

      {actionData?.error && (
        <div className="mb-4 text-red-400 bg-red-500/10 border border-red-700 py-3 px-4 rounded-lg text-sm">
          {actionData.error}
        </div>
      )}
      {actionData?.success && (
        <div className="mb-4 text-green-400 bg-green-500/10 border border-green-700 py-3 px-4 rounded-lg text-sm">
          {actionData.success}
        </div>
      )}

      {!data.loggedIn && (
        <div className="space-y-3">
          <a
            href={`/login?redirectTo=${encodeURIComponent(data.currentPath)}`}
            className="block text-center py-3 px-6 bg-[#ed1b2f] text-white font-semibold rounded-lg hover:bg-[#d4192a] transition cursor-pointer"
          >
            Log in to respond
          </a>
          <a
            href={`/signup?redirectTo=${encodeURIComponent(data.currentPath)}`}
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
            this transfer is for <span className="text-white">{transfer.toEmail}</span>. Log out
            and sign in with that email to respond.
          </p>
          <a
            href="/logout"
            className="inline-block py-3 px-6 border border-gray-700 text-white font-medium rounded-lg hover:bg-white/5 transition cursor-pointer"
          >
            Log out
          </a>
        </div>
      )}

      {data.loggedIn && data.emailMatches && data.ownedAccounts.length === 0 && (
        <p className="text-sm text-gray-400 text-center">
          You need to be an OWNER of an account to accept a lobby transfer. Log in with an
          account you own, or ask someone to accept on your behalf.
        </p>
      )}

      {data.loggedIn && data.emailMatches && data.ownedAccounts.length > 0 && !actionData?.success && (
        <div className="space-y-4">
          <Form method="post" className="space-y-3">
            <input type="hidden" name="_csrf" value={data.csrfToken} />
            <input type="hidden" name="intent" value="accept-transfer" />
            <label htmlFor="targetAccountId" className="block text-sm font-medium text-white">
              Receiving account
            </label>
            <select
              id="targetAccountId"
              name="targetAccountId"
              required
              className="input w-full cursor-pointer"
            >
              {data.ownedAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 px-6 bg-[#ed1b2f] text-white font-semibold rounded-lg hover:bg-[#d4192a] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? "Accepting..." : "Accept transfer"}
            </button>
          </Form>
          <Form method="post">
            <input type="hidden" name="_csrf" value={data.csrfToken} />
            <input type="hidden" name="intent" value="decline-transfer" />
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 px-6 border border-gray-700 text-white font-medium rounded-lg hover:bg-white/5 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Decline
            </button>
          </Form>
        </div>
      )}
    </Shell>
  );
}
