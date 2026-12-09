import { useLoaderData, Link, redirect, useFetcher } from "react-router";
import type { Route } from "./+types/_layout.lobbies";
import { cn, useImageTransform } from "@secretlobby/ui";

export function meta() {
  return [{ title: "Lobbies - Admin" }];
}

interface LobbyCard {
  id: string;
  name: string;
  slug: string;
  title: string | null;
  isStarred: boolean;
  isPublished: boolean;
  bannerUrl: string | null;
  createdAt: string;
}

export async function loader({ request }: Route.LoaderArgs) {
  const { getSession, requireUserAuth, getCsrfToken } = await import("@secretlobby/auth");
  const { listVisibleLobbyIds } = await import("@secretlobby/auth/lobby-permissions");
  const { getPublicUrl } = await import("@secretlobby/storage");
  const { prisma } = await import("@secretlobby/db");
  const { getAccountPlanLimits } = await import("~/models/queries/subscription.server");

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  if (!accountId) {
    throw redirect("/login");
  }

  const { accountIds, extraLobbyIds } = await listVisibleLobbyIds(session, accountId);

  const [lobbies, limits, csrfToken] = await Promise.all([
    prisma.lobby.findMany({
      where: { OR: [{ accountId: { in: accountIds } }, { id: { in: extraLobbyIds } }] },
      orderBy: [{ isStarred: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        accountId: true,
        name: true,
        slug: true,
        title: true,
        isDefault: true,
        isStarred: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
        bannerMedia: {
          select: {
            id: true,
            key: true,
            filename: true,
            type: true,
          },
        },
      },
    }),
    getAccountPlanLimits(accountId),
    getCsrfToken(request),
  ]);

  const lobbyCards: LobbyCard[] = lobbies.map((lobby) => ({
    id: lobby.id,
    name: lobby.name,
    slug: lobby.slug,
    title: lobby.title,
    isStarred: lobby.isStarred,
    isPublished: lobby.isPublished,
    bannerUrl: lobby.bannerMedia ? getPublicUrl(lobby.bannerMedia.key) : null,
    createdAt: lobby.createdAt.toISOString(),
  }));

  // The plan cap is about lobbies the current account owns, not everything
  // visible in this list (which can include lobbies from other accounts via
  // per-lobby team membership) — so count those separately from the display
  // list.
  const ownedCount = lobbies.filter((lobby) => lobby.accountId === accountId).length;
  const canCreateMore = limits.maxLobbies === -1 || ownedCount < limits.maxLobbies;

  return {
    lobbies: lobbyCards,
    limits: {
      current: ownedCount,
      max: limits.maxLobbies,
      canCreate: canCreateMore,
    },
    csrfToken,
  };
}

export async function action({ request }: Route.ActionArgs) {
  const { getSession, requireUserAuth } = await import("@secretlobby/auth");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { toggleLobbyStar } = await import("~/models/mutations/lobby.server");

  await csrfProtect(request);

  const { session } = await getSession(request);
  requireUserAuth(session);

  const formData = await request.formData();
  const intent = formData.get("intent");
  const lobbyId = formData.get("lobbyId") as string;

  if (intent === "toggle-star" && lobbyId) {
    const { resolveLobbyPermissions } = await import("@secretlobby/auth/lobby-permissions");
    const { lobby, permissions } = await resolveLobbyPermissions(session, lobbyId);
    if (!lobby || !permissions.canEditSettings) {
      return { error: "Lobby not found" };
    }
    await toggleLobbyStar(lobbyId);
    return { success: true };
  }

  return { error: "Invalid action" };
}

export default function LobbiesPage() {
  const { lobbies, limits, csrfToken } = useLoaderData<typeof loader>();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Lobbies</h1>
          <p className="text-sm text-theme-secondary mt-1">
            Manage your lobbies. Each lobby has its own content, theme, and settings.
          </p>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-sm text-theme-secondary">
            {limits.current} / {limits.max === -1 ? "unlimited" : limits.max} lobbies
          </span>
          {limits.canCreate ? (
            <Link
              to="new"
              className="px-4 py-2 btn-primary rounded-lg transition cursor-pointer"
            >
              Create Lobby
            </Link>
          ) : (
            <span className="px-4 py-2 text-sm text-theme-muted bg-theme-tertiary rounded-lg">
              Upgrade to create more
            </span>
          )}
        </div>
      </div>

      {/* Lobby Grid */}
      {lobbies.length === 0 ? (
        <div className="text-center py-12 bg-theme-secondary rounded-xl border border-theme">
          <p className="text-theme-secondary">No lobbies yet. Create your first lobby to get started.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {lobbies.map((lobby) => (
            <LobbyCard key={lobby.id} lobby={lobby} csrfToken={csrfToken} />
          ))}
        </div>
      )}
    </div>
  );
}

function StarIcon({ filled }: { filled: boolean }) {
  return filled ? (
    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  ) : (
    <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
    </svg>
  );
}

function LobbyCard({ lobby, csrfToken }: { lobby: LobbyCard; csrfToken: string }) {
  const { transformUrl, generateSrcSet } = useImageTransform();
  const fetcher = useFetcher();

  const optimisticStarred =
    fetcher.formData?.get("intent") === "toggle-star"
      ? !lobby.isStarred
      : lobby.isStarred;

  const bannerBaseWidth = 640;
  const bannerHeighPx = 128;
  const bannerWidths = [320, 640, 960, 1280];

  const bannerSrc = lobby.bannerUrl
    ? transformUrl(lobby.bannerUrl, { width: bannerBaseWidth })
    : null;
  const bannerSrcSet = lobby.bannerUrl
    ? generateSrcSet(lobby.bannerUrl, bannerWidths)
    : null;

  return (
    <div className="bg-theme-secondary rounded-xl border border-theme overflow-hidden group transition hover:border-[var(--color-accent)] hover:shadow-lg">
      <Link
        to={`/lobby/${lobby.id}`}
        className="block cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
      >
        {/* Banner / Preview */}
        <div className="h-32 bg-theme-tertiary relative">
          {lobby.bannerUrl ? (
            <img
              src={bannerSrc || lobby.bannerUrl}
              srcSet={bannerSrcSet || undefined}
              sizes="(min-width: 1024px) 336px, (min-width: 768px) 354px, 340px"
              width={bannerBaseWidth}
              height={bannerHeighPx}
              loading="lazy"
              alt={lobby.name}
              className="w-full h-full object-cover transition group-hover:scale-[1.02]"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-theme-muted">
              <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
          )}

          {/* Published status */}
          <div
            className={cn(
              "absolute top-2 right-2 px-2 py-1 text-xs font-medium rounded-full",
              lobby.isPublished
                ? "bg-green-500/20 text-green-400"
                : "bg-yellow-500/20 text-yellow-400",
            )}
          >
            {lobby.isPublished ? "Published" : "Draft"}
          </div>
        </div>
      </Link>

      {/* Content */}
      <div className="p-4 flex items-start justify-between gap-2">
        <Link to={`/lobby/${lobby.id}`} className="min-w-0 cursor-pointer">
          <h3 className="font-semibold text-theme-primary truncate group-hover:text-[var(--color-accent)] transition">
            {lobby.title || lobby.name}
          </h3>
          <p className="text-sm text-theme-muted mt-1">/{lobby.slug}</p>
        </Link>
        <fetcher.Form method="post">
          <input type="hidden" name="_csrf" value={csrfToken} />
          <input type="hidden" name="intent" value="toggle-star" />
          <input type="hidden" name="lobbyId" value={lobby.id} />
          <button
            type="submit"
            className={cn(
              "p-1 rounded transition cursor-pointer",
              optimisticStarred
                ? "text-(--color-brand-red)"
                : "text-theme-muted hover:text-theme-secondary",
            )}
            title={optimisticStarred ? "Unstar lobby" : "Star lobby"}
          >
            <StarIcon filled={optimisticStarred} />
          </button>
        </fetcher.Form>
      </div>
    </div>
  );
}
