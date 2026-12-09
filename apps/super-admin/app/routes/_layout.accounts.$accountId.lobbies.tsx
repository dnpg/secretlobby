import { Link, useLoaderData } from "react-router";
import type { Route } from "./+types/_layout.accounts.$accountId.lobbies";
import { requireAdminSession } from "~/lib/auth.server";
import { prisma } from "@secretlobby/db";

export function meta() {
  return [{ title: "Account Lobbies - Super Admin" }];
}

export async function loader({ params, request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const { accountId } = params;

  // Explicit select: `include` returns every Lobby scalar, and this payload is
  // serialized into the page — `password` (AES ciphertext) and `settings` must
  // never reach the browser.
  const lobbies = await prisma.lobby.findMany({
    where: { accountId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      accountId: true,
      name: true,
      slug: true,
      isPublished: true,
      isDefault: true,
      createdAt: true,
      _count: {
        select: {
          tracks: true,
        },
      },
    },
  });

  // Get base domain from environment
  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";

  const url = new URL(request.url);
  const hostname = request.headers.get("host") || url.hostname;
  const isLocalDev = hostname.includes("localhost") || hostname.includes(".local");
  const protocol = isLocalDev ? "http" : "https";

  return {
    lobbies,
    baseDomain,
    protocol,
  };
}

export default function AccountLobbies() {
  const { lobbies, baseDomain, protocol } = useLoaderData<typeof loader>();

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">Lobbies ({lobbies.length})</h3>
      </div>

      {lobbies.length > 0 ? (
        <div className="card overflow-hidden">
          <table className="table-theme">
            <thead>
              <tr>
                <th>Name</th>
                <th>Slug</th>
                <th>Status</th>
                <th>Tracks</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {lobbies.map((lobby) => {
                const lobbyUrl = `${protocol}://${lobby.slug}.${baseDomain}`;

                return (
                  <tr key={lobby.id}>
                    <td>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{lobby.name}</span>
                        {lobby.isDefault && (
                          <span className="px-1.5 py-0.5 text-xs rounded bg-(--color-brand-red-muted) text-(--color-brand-red)">
                            Default
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="text-theme-secondary font-mono text-sm">
                      {lobby.slug}
                    </td>
                    <td>
                      <span
                        className={`px-2 py-1 text-xs rounded-full ${
                          lobby.isPublished
                            ? "bg-green-500/20 text-green-400"
                            : "bg-yellow-500/20 text-yellow-400"
                        }`}
                      >
                        {lobby.isPublished ? "Published" : "Draft"}
                      </span>
                    </td>
                    <td className="text-theme-secondary">
                      {lobby._count.tracks}
                    </td>
                    <td className="text-theme-secondary text-sm">
                      {new Date(lobby.createdAt).toLocaleDateString()}
                    </td>
                    <td>
                      <div className="flex items-center gap-3">
                        <Link
                          to={`/accounts/${lobby.accountId}/lobbies/${lobby.id}`}
                          className="link-primary transition text-sm cursor-pointer"
                        >
                          Configure
                        </Link>
                        <a
                          href={lobbyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="link-primary transition text-sm cursor-pointer"
                        >
                          View
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card p-12 text-center">
          <p className="text-theme-secondary">No lobbies created yet.</p>
        </div>
      )}
    </div>
  );
}
