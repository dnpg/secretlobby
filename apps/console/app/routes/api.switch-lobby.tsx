import type { Route } from "./+types/api.switch-lobby";

export async function action({ request }: Route.ActionArgs) {
  const { getSession, updateSession, requireUserAuth } = await import("@secretlobby/auth");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { resolveLobbyPermissions } = await import("@secretlobby/auth/lobby-permissions");

  await csrfProtect(request);

  const { session } = await getSession(request);
  requireUserAuth(session);

  const formData = await request.formData();
  const intent = formData.get("intent");
  const lobbyId = formData.get("lobbyId") as string;

  if (intent !== "switch-lobby" || !lobbyId) {
    return Response.json({ error: "Invalid request" }, { status: 400 });
  }

  // Verify the caller may view this lobby (account membership or per-lobby
  // team membership — not just "belongs to the current account").
  const { lobby, permissions } = await resolveLobbyPermissions(session, lobbyId);
  if (!lobby || !permissions.canViewLobby) {
    return Response.json({ error: "Lobby not found" }, { status: 404 });
  }

  // Update session with new lobby
  const { response } = await updateSession(request, {
    currentLobbyId: lobby.id,
    currentLobbySlug: lobby.slug,
  });

  // Return success with Set-Cookie header from the updateSession response
  return new Response(JSON.stringify({ success: true, lobbyId: lobby.id }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": response.headers.get("Set-Cookie") || "",
    },
  });
}
