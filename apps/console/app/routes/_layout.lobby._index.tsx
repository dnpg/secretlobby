import { useEffect } from "react";
import { Form, useLoaderData, useActionData, useNavigation, redirect } from "react-router";
import type { Route } from "./+types/_layout.lobby._index";
import { cn, RichTextEditor } from "@secretlobby/ui";
import { toast } from "sonner";

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Content - Admin` }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getSession, requireUserAuth, getCsrfToken } = await import("@secretlobby/auth");
  const { getLobbyById } = await import("~/models/queries/lobby.server");

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  if (!accountId) {
    throw redirect("/login");
  }

  const { lobbyId } = params;
  if (!lobbyId) {
    throw redirect("/lobbies");
  }

  const [lobby, csrfToken] = await Promise.all([
    getLobbyById(lobbyId),
    getCsrfToken(request),
  ]);
  if (!lobby || lobby.accountId !== accountId) {
    throw redirect("/lobbies");
  }

  return {
    lobby: {
      id: lobby.id,
      name: lobby.name,
      title: lobby.title,
      description: lobby.description,
      seoTitle: lobby.seoTitle,
      seoDescription: lobby.seoDescription,
    },
    csrfToken,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { getSession, requireUserAuth } = await import("@secretlobby/auth");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { getLobbyById } = await import("~/models/queries/lobby.server");
  const { updateLobbyContent } = await import("~/models/mutations/lobby.server");
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:lobby-content" });

  await csrfProtect(request);

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  if (!accountId) {
    return { error: "Not authenticated" };
  }

  const { lobbyId } = params;
  if (!lobbyId) {
    return { error: "Lobby ID required" };
  }

  const lobby = await getLobbyById(lobbyId);
  if (!lobby || lobby.accountId !== accountId) {
    return { error: "Lobby not found" };
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  try {
    switch (intent) {
      case "update-content": {
        const name = (formData.get("name") as string)?.trim();
        if (!name) {
          return { error: "Lobby name is required" };
        }
        const title = formData.get("displayTitle") as string;
        const description = formData.get("displayDescription") as string;
        const seoTitle = formData.get("seoTitle") as string;
        const seoDescription = formData.get("seoDescription") as string;
        await updateLobbyContent(lobbyId, {
          name,
          title: title || null,
          description: description || null,
          seoTitle: seoTitle || null,
          seoDescription: seoDescription || null,
        });
        return { success: "Lobby content updated successfully" };
      }

      default:
        return { error: "Invalid action" };
    }
  } catch (error) {
    logger.error({ error: formatError(error) }, "Lobby content update error");
    return { error: "Operation failed" };
  }
}

export default function LobbyContentPage() {
  const { lobby, csrfToken } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  useEffect(() => {
    if (actionData?.success) toast.success(actionData.success);
    if (actionData?.error) toast.error(actionData.error);
  }, [actionData]);

  return (
    <div className="space-y-8">
      <section className="bg-theme-secondary rounded-xl p-6 border border-theme">
        <h2 className="text-lg font-semibold mb-4">Lobby Content</h2>
        <Form method="post" className="space-y-6">
          <input type="hidden" name="_csrf" value={csrfToken} />
          <input type="hidden" name="intent" value="update-content" />

          <div>
            <label className="block text-sm font-medium mb-2">Lobby Name</label>
            <p className="text-xs text-theme-muted mb-1">Internal name used to identify this lobby in the console</p>
            <input
              type="text"
              name="name"
              defaultValue={lobby.name}
              required
              className="input w-full"
              placeholder="Enter lobby name"
            />
          </div>

          <hr className="border-theme" />

          <div>
            <label className="block text-sm font-medium mb-2">Display Title</label>
            <p className="text-xs text-theme-muted mb-1">Shown to visitors on the lobby page</p>
            <input
              type="text"
              name="displayTitle"
              defaultValue={lobby.title || ""}
              className="input w-full"
              placeholder="Enter display title"
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">Display Description</label>
            <p className="text-xs text-theme-muted mb-1">Shown to visitors on the lobby page</p>
            <RichTextEditor
              name="displayDescription"
              defaultValue={lobby.description || ""}
              placeholder="Enter display description..."
              features={["bold", "italic", "underline", "textAlign", "heading", "bulletList", "orderedList", "link", "blockquote", "htmlSource"]}
            />
          </div>

          <hr className="border-theme" />

          <div>
            <label className="block text-sm font-medium mb-2">SEO Title</label>
            <p className="text-xs text-theme-muted mb-1">Used for search engine results and browser tab</p>
            <input
              type="text"
              name="seoTitle"
              defaultValue={lobby.seoTitle || ""}
              className="input w-full"
              placeholder="Enter SEO title"
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">SEO Description</label>
            <p className="text-xs text-theme-muted mb-1">Shown in search engine result snippets</p>
            <textarea
              name="seoDescription"
              defaultValue={lobby.seoDescription || ""}
              className="input w-full"
              rows={3}
              placeholder="Enter SEO description"
            />
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className={cn(
              "px-6 py-2 btn-primary rounded-lg transition disabled:opacity-50 cursor-pointer",
              isSubmitting && "cursor-not-allowed",
            )}
          >
            Save Content
          </button>
        </Form>
      </section>
    </div>
  );
}
