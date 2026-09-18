import { useEffect } from "react";
import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/_layout.lobby.transfer";
import { cn } from "@secretlobby/ui";
import { toast } from "sonner";

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Transfer — Admin` }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getCsrfToken } = await import("@secretlobby/auth");
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { getPendingLobbyTransfer, getLobbyTransferHistory } = await import(
    "~/models/queries/lobby-transfer.server"
  );

  const { lobbyId } = params;
  const { lobby, permissions } = await requireLobbyPermission(request, lobbyId, "canViewLobby", "/lobbies");

  // Only an account OWNER may give a lobby away — canManageTeam (co-owners
  // included) is not enough here.
  if (!permissions.isAccountOwner) {
    throw redirect(`/lobby/${lobby.id}`);
  }

  const [pendingTransfer, history, csrfToken] = await Promise.all([
    getPendingLobbyTransfer(lobby.id),
    getLobbyTransferHistory(lobby.id),
    getCsrfToken(request),
  ]);

  return {
    lobby: { id: lobby.id, name: lobby.name },
    pendingTransfer,
    history,
    csrfToken,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { sendLobbyTransferRequestEmail } = await import("@secretlobby/email");
  const { prisma } = await import("@secretlobby/db");
  const { requestLobbyTransfer, cancelLobbyTransfer } = await import(
    "~/models/mutations/lobby-transfer.server"
  );
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:lobby-transfer" });

  await csrfProtect(request);

  const { lobbyId } = params;
  const { session, lobby, permissions } = await requireLobbyPermission(
    request,
    lobbyId,
    "canViewLobby",
    "/lobbies",
  );

  if (!permissions.isAccountOwner) {
    return { error: "Only an account owner can transfer this lobby" };
  }

  const formData = await request.formData();
  const intent = formData.get("intent");
  const authUrl = process.env.AUTH_URL || "http://localhost:3001";

  try {
    switch (intent) {
      case "request-transfer": {
        const toEmail = (formData.get("toEmail") as string || "").trim();
        if (!toEmail) return { error: "Email is required" };

        const account = await prisma.account.findUnique({
          where: { id: lobby.accountId },
          select: { name: true },
        });

        const result = await requestLobbyTransfer({
          lobbyId: lobby.id,
          fromAccountId: lobby.accountId,
          toEmail,
          requestedById: session.userId!,
        });
        if (!result.ok) {
          if (result.error === "already_pending") {
            return { error: "There's already a pending transfer for this lobby. Cancel it first." };
          }
          return { error: "Enter a valid email address" };
        }

        try {
          const acceptUrl = `${authUrl}/transfer/accept/${result.token}`;
          await sendLobbyTransferRequestEmail({
            to: result.toEmail,
            lobbyName: lobby.name,
            fromAccountName: account?.name || "A Secret Lobby account",
            acceptUrl,
            expiresAt: result.expiresAt,
          });
        } catch (err) {
          logger.error(
            { error: formatError(err), lobbyId: lobby.id },
            "Failed to send lobby transfer request email",
          );
          return { error: `Transfer created for ${result.toEmail}, but the email failed to send.` };
        }
        return { success: `Transfer request sent to ${result.toEmail}` };
      }

      case "cancel-transfer": {
        const transferId = formData.get("transferId") as string;
        if (!transferId) return { error: "Transfer ID required" };
        const result = await cancelLobbyTransfer(transferId, lobby.id);
        if (!result.ok) return { error: "Transfer not found" };
        return { success: "Transfer cancelled" };
      }

      default:
        return { error: "Invalid action" };
    }
  } catch (error) {
    logger.error({ error: formatError(error) }, "Lobby transfer action error");
    return { error: "Operation failed" };
  }
}

const STATUS_STYLES: Record<string, string> = {
  PENDING: "bg-yellow-500/10 text-yellow-400",
  ACCEPTED: "bg-green-500/10 text-green-400",
  DECLINED: "bg-red-500/10 text-red-400",
  CANCELLED: "bg-theme-tertiary text-theme-muted",
  EXPIRED: "bg-theme-tertiary text-theme-muted",
};

export default function LobbyTransferPage() {
  const { lobby, pendingTransfer, history, csrfToken } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  useEffect(() => {
    if (actionData?.success) toast.success(actionData.success);
    if (actionData?.error) toast.error(actionData.error);
  }, [actionData]);

  return (
    <div className="space-y-8 max-w-2xl">
      <section>
        <h2 className="text-xl font-semibold">Transfer Lobby</h2>
        <p className="text-sm text-theme-secondary mt-1">
          Give <span className="font-medium">{lobby.name}</span> to another account. They must
          accept before anything moves.
        </p>
      </section>

      {pendingTransfer ? (
        <section className="card p-5">
          <h3 className="font-medium mb-2">Pending transfer</h3>
          <p className="text-sm text-theme-secondary">
            Waiting on <span className="font-medium">{pendingTransfer.toEmail}</span> to accept.
          </p>
          <p className="text-xs text-theme-muted mt-1">
            Expires {new Date(pendingTransfer.expiresAt).toLocaleString()}
          </p>
          <Form method="post" className="mt-4">
            <input type="hidden" name="_csrf" value={csrfToken} />
            <input type="hidden" name="intent" value="cancel-transfer" />
            <input type="hidden" name="transferId" value={pendingTransfer.id} />
            <button
              type="submit"
              disabled={isSubmitting}
              className={cn(
                "px-4 py-2 text-sm rounded-lg transition border border-red-500/30 text-red-500 hover:bg-red-500/10",
                isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
              )}
            >
              Cancel Transfer
            </button>
          </Form>
        </section>
      ) : (
        <section className="card p-5">
          <Form method="post" className="space-y-4">
            <input type="hidden" name="_csrf" value={csrfToken} />
            <input type="hidden" name="intent" value="request-transfer" />
            <div>
              <label htmlFor="toEmail" className="block text-sm font-medium mb-1">
                Recipient email
              </label>
              <input
                id="toEmail"
                name="toEmail"
                type="email"
                required
                placeholder="owner@theirband.com"
                className="input w-full"
              />
              <p className="text-xs text-theme-muted mt-1">
                They'll get an email to review and accept the transfer from an account they own.
              </p>
            </div>
            <button
              type="submit"
              disabled={isSubmitting}
              className={cn(
                "px-4 py-2 text-sm font-medium rounded-lg btn-primary transition",
                isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
              )}
            >
              {isSubmitting ? "Sending..." : "Request Transfer"}
            </button>
          </Form>
        </section>
      )}

      {history.length > 0 && (
        <section>
          <h3 className="font-medium mb-3">History</h3>
          <div className="space-y-2">
            {history.map((t) => (
              <div key={t.id} className="card p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm">{t.toEmail}</div>
                  <div className="text-xs text-theme-muted">
                    {new Date(t.createdAt).toLocaleString()}
                  </div>
                </div>
                <span className={cn("px-2 py-1 text-xs rounded-full", STATUS_STYLES[t.status])}>
                  {t.status}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
