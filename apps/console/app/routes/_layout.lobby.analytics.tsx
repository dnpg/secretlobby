import { useLoaderData } from "react-router";
import type { Route } from "./+types/_layout.lobby.analytics";
import { AnalyticsView } from "@secretlobby/ui";
import { getAnalyticsForPeriod, lastNDaysWindow } from "@secretlobby/db";

export function meta() {
  return [{ title: "Lobby Analytics — Admin" }];
}

const WINDOW_DAYS = 30;

export async function loader({ request, params }: Route.LoaderArgs) {
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");

  // Per-lobby permission check — never serve analytics for a lobby this
  // user cannot view, even if the URL is crafted manually.
  const { lobby } = await requireLobbyPermission(request, params.lobbyId, "canViewLobby");

  const { from, to } = lastNDaysWindow(WINDOW_DAYS);
  const data = await getAnalyticsForPeriod({ from, to, lobbyId: lobby.id });
  return { data, windowDays: WINDOW_DAYS };
}

export default function LobbyAnalyticsPage() {
  const { data, windowDays } = useLoaderData<typeof loader>();
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">Analytics</h2>
        <p className="text-sm text-theme-secondary mt-1">
          Last {windowDays} days for this lobby. Updated live as visitors interact.
        </p>
      </div>
      <AnalyticsView data={data} showTopLobbies={false} />
    </div>
  );
}
