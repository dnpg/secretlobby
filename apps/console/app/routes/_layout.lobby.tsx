import { useEffect } from "react";
import { Outlet, redirect, useLoaderData, Form, useNavigation, useActionData, Link } from "react-router";
import type { Route } from "./+types/_layout.lobby";
import { cn } from "@secretlobby/ui";
import { toast } from "sonner";

// Page Builder icon (grid/layout)
function PageBuilderIcon() {
  return (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 016 3.75h2.25A2.25 2.25 0 0110.5 6v2.25a2.25 2.25 0 01-2.25 2.25H6a2.25 2.25 0 01-2.25-2.25V6zM3.75 15.75A2.25 2.25 0 016 13.5h2.25a2.25 2.25 0 012.25 2.25V18a2.25 2.25 0 01-2.25 2.25H6A2.25 2.25 0 013.75 18v-2.25zM13.5 6a2.25 2.25 0 012.25-2.25H18A2.25 2.25 0 0120.25 6v2.25A2.25 2.25 0 0118 10.5h-2.25a2.25 2.25 0 01-2.25-2.25V6zM13.5 15.75a2.25 2.25 0 012.25-2.25H18a2.25 2.25 0 012.25 2.25V18A2.25 2.25 0 0118 20.25h-2.25A2.25 2.25 0 0113.5 18v-2.25z" />
    </svg>
  );
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { updateSession, generatePreviewToken, getCsrfToken } = await import("@secretlobby/auth");
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { getLobbyById } = await import("~/models/queries/lobby.server");
  const { getAccountWithBasicInfo } = await import("~/models/queries/account.server");

  const { session, lobby: lobbySummary, permissions } = await requireLobbyPermission(
    request,
    params.lobbyId,
    "canViewLobby",
  );

  // The layout needs fields beyond id/accountId/name/slug (title, star,
  // publish state), so fetch the full row now that access is confirmed.
  const [lobby, account] = await Promise.all([
    getLobbyById(lobbySummary.id),
    getAccountWithBasicInfo(lobbySummary.accountId),
  ]);

  if (!lobby) {
    throw redirect("/lobbies");
  }

  if (!account) {
    throw redirect("/login");
  }

  // Update session with current lobby if different
  if (session.currentLobbyId !== lobby.id) {
    await updateSession(request, {
      currentLobbyId: lobby.id,
      currentLobbySlug: lobby.slug,
    });
  }

  // Generate preview token for unpublished lobbies
  const previewToken = !lobby.isPublished
    ? generatePreviewToken(lobby.id, lobby.accountId)
    : null;

  // Build lobby URL
  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";
  const url = new URL(request.url);
  const hostname = request.headers.get("host") || url.hostname;
  const isLocalDev = hostname.includes("localhost") || hostname.includes(".local") || hostname.startsWith("127.0.0.1");
  const protocol = isLocalDev ? "http" : "https";

  let lobbyUrl = `${protocol}://${lobby.slug}.${baseDomain}`;

  // Add preview token for unpublished lobbies
  if (previewToken) {
    lobbyUrl += `?preview=${previewToken}`;
  }

  const csrfToken = await getCsrfToken(request);

  return {
    lobby: {
      id: lobby.id,
      name: lobby.name,
      slug: lobby.slug,
      title: lobby.title,
      isStarred: lobby.isStarred,
      isPublished: lobby.isPublished,
    },
    lobbyUrl,
    baseDomain,
    csrfToken,
    permissions,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { updateLobby, toggleLobbyStar } = await import("~/models/mutations/lobby.server");
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:lobby" });

  await csrfProtect(request);

  // Publish/unpublish/star are settings-level powers.
  const { lobby: lobbyRef } = await requireLobbyPermission(
    request,
    params.lobbyId,
    "canEditSettings",
  );
  const lobbyId = lobbyRef.id;

  const formData = await request.formData();
  const intent = formData.get("intent");

  try {
    switch (intent) {
      case "publish": {
        await updateLobby(lobbyId, { isPublished: true });
        return { success: "Lobby published successfully" };
      }

      case "unpublish": {
        await updateLobby(lobbyId, { isPublished: false });
        return { success: "Lobby unpublished" };
      }

      case "toggle-star": {
        const updated = await toggleLobbyStar(lobbyId);
        return { success: updated.isStarred ? "Lobby starred" : "Lobby unstarred" };
      }

      default:
        return { error: "Invalid action" };
    }
  } catch (error) {
    logger.error({ error: formatError(error) }, "Lobby action error");
    return { error: "Operation failed" };
  }
}

// External link icon
function ExternalIcon() {
  return (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13.5 6H5.25A2.25 2.25 0 003 8.25v10.5A2.25 2.25 0 005.25 21h10.5A2.25 2.25 0 0018 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" />
    </svg>
  );
}

// Eye icon for preview
function EyeIcon() {
  return (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  );
}

export default function LobbyLayout() {
  const { lobby, lobbyUrl, baseDomain, csrfToken, permissions } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";
  const canEditSettings = permissions.canEditSettings;

  useEffect(() => {
    if (actionData?.success) {
      toast.success(actionData.success);
    }
    if (actionData?.error) {
      toast.error(actionData.error);
    }
  }, [actionData]);

  return (
    <div className="space-y-6">
      {/* Lobby Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-bold">{lobby.title || lobby.name}</h1>
            {canEditSettings ? (
              <Form method="post">
                <input type="hidden" name="_csrf" value={csrfToken} />
                <input type="hidden" name="intent" value="toggle-star" />
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={cn(
                    "p-1 rounded transition cursor-pointer",
                    lobby.isStarred
                      ? "text-(--color-brand-red)"
                      : "text-theme-muted hover:text-theme-secondary",
                    isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
                  )}
                  title={lobby.isStarred ? "Unstar lobby" : "Star lobby"}
                >
                  {lobby.isStarred ? (
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                    </svg>
                  ) : (
                    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                    </svg>
                  )}
                </button>
              </Form>
            ) : lobby.isStarred ? (
              <span className="p-1 text-(--color-brand-red)" title="Starred lobby">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                </svg>
              </span>
            ) : null}
            <span
              className={cn(
                "px-2 py-1 text-xs font-medium rounded-full",
                lobby.isPublished
                  ? "bg-green-500/15 text-green-500"
                  : "bg-yellow-500/15 text-yellow-500"
              )}
            >
              {lobby.isPublished ? "Published" : "Draft"}
            </span>
          </div>
          <p className="text-sm text-theme-muted mt-1">
            {lobby.slug}.{baseDomain}
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center gap-3">
          {/* Editor Button */}
          <Link
            to={`/page-builder/${lobby.id}`}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition cursor-pointer border border-theme text-theme-secondary hover:text-theme-primary hover:bg-theme-tertiary"
          >
            <PageBuilderIcon />
            Editor
          </Link>

          {/* View / Preview Button */}
          <a
            href={lobbyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(
              "inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition cursor-pointer",
              lobby.isPublished
                ? "btn-secondary"
                : "border border-theme text-theme-secondary hover:text-theme-primary hover:bg-theme-tertiary"
            )}
          >
            {lobby.isPublished ? (
              <>
                <ExternalIcon />
                View
              </>
            ) : (
              <>
                <EyeIcon />
                Preview
              </>
            )}
          </a>

          {/* Publish / Unpublish Button */}
          {canEditSettings && (
            <Form method="post">
              <input type="hidden" name="_csrf" value={csrfToken} />
              {lobby.isPublished ? (
                <>
                  <input type="hidden" name="intent" value="unpublish" />
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className={cn(
                      "px-4 py-2 text-sm font-medium rounded-lg transition",
                      "border border-yellow-500/30 text-yellow-500 hover:border-yellow-500/50 hover:bg-yellow-500/10",
                      isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                    )}
                  >
                    {isSubmitting ? "Saving..." : "Unpublish"}
                  </button>
                </>
              ) : (
                <>
                  <input type="hidden" name="intent" value="publish" />
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className={cn(
                      "px-4 py-2 text-sm font-medium rounded-lg transition btn-primary",
                      isSubmitting ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
                    )}
                  >
                    {isSubmitting ? "Publishing..." : "Publish Lobby"}
                  </button>
                </>
              )}
            </Form>
          )}
        </div>
      </div>

      {/* Draft Notice */}
      {!lobby.isPublished && (
        <div className="p-4 rounded-lg bg-yellow-500/10 border border-yellow-500/20">
          <div className="flex items-start gap-3">
            <svg className="w-5 h-5 text-yellow-500 flex-shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
            </svg>
            <div>
              <p className="text-sm font-medium text-yellow-500">This lobby is in draft mode</p>
              <p className="text-sm text-yellow-500/80 mt-1">
                Visitors cannot see this lobby until you publish it. Use the "Preview" button to see how it looks. The preview link is only valid for 1 hour.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Lobby Content */}
      <Outlet context={{ lobby }} />
    </div>
  );
}

// Export a type-safe hook for child routes to access lobby context
export interface LobbyContext {
  lobby: {
    id: string;
    name: string;
    slug: string;
    title: string | null;
    isStarred: boolean;
    isPublished: boolean;
  };
}
