import { useMemo } from "react";
import { useLoaderData, Link } from "react-router";
import type { Route } from "./+types/_layout.lobbies";
import { requireAdminSession } from "~/lib/auth.server";
import { prisma } from "@secretlobby/db";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  createSortableHeader,
  createDateColumn,
  parsePositiveInt,
} from "@secretlobby/data-table";
import type { FilterConfig } from "@secretlobby/data-table";

const CLIENT_SIDE_LIMIT = 200;

export function meta() {
  return [{ title: "Lobbies - Super Admin" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const url = new URL(request.url);
  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";
  const hostname = request.headers.get("host") || url.hostname;
  const isLocalDev =
    hostname.includes("localhost") || hostname.includes(".local");
  const protocol = isLocalDev ? "http" : "https";

  const totalUnfiltered = await prisma.lobby.count();
  const isServerSide = totalUnfiltered > CLIENT_SIDE_LIMIT;

  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 25, 100);
  const search = url.searchParams.get("search") || "";
  const sortBy = url.searchParams.get("sortBy") || "createdAt";
  const sortOrder = url.searchParams.get("sortOrder") || "desc";
  const statusFilter = url.searchParams.get("status") || "";

  const where: any = { AND: [] as any[] };

  if (search) {
    where.AND.push({
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        { slug: { contains: search, mode: "insensitive" } },
        { account: { name: { contains: search, mode: "insensitive" } } },
      ],
    });
  }

  if (statusFilter === "published") {
    where.AND.push({ isPublished: true });
  } else if (statusFilter === "draft") {
    where.AND.push({ isPublished: false });
  }

  if (where.AND.length === 0) delete where.AND;

  // Keys are the column ids the DataTable puts in `sortBy`; values are the
  // Prisma fields they map to.
  const sortableFields: Record<string, string> = {
    name: "name",
    slug: "slug",
    createdAt: "createdAt",
    status: "isPublished",
  };
  const orderBy: any = sortableFields[sortBy]
    ? { [sortableFields[sortBy]]: sortOrder === "asc" ? "asc" : "desc" }
    : { createdAt: "desc" };

  // Explicit select: `include` would return every Lobby scalar, and this payload
  // is serialized into the page — `password` (AES ciphertext) and `settings`
  // must never reach the browser.
  const select = {
    id: true,
    name: true,
    slug: true,
    isPublished: true,
    isDefault: true,
    accessPolicy: true,
    passwordRequired: true,
    createdAt: true,
    account: {
      select: {
        id: true,
        name: true,
        slug: true,
        domains: {
          where: { status: "VERIFIED" as const },
          select: { domain: true },
        },
        users: {
          where: { role: "OWNER" as const },
          take: 1,
          select: {
            user: { select: { email: true, name: true } },
          },
        },
      },
    },
    _count: {
      select: {
        tracks: true,
        playlists: true,
        lobbyUsers: true,
      },
    },
  };

  const [lobbies, filteredCount] = await Promise.all([
    prisma.lobby.findMany({
      where: where.AND ? where : undefined,
      orderBy,
      ...(isServerSide ? { take: limit, skip: (page - 1) * limit } : {}),
      select,
    }),
    prisma.lobby.count({ where: where.AND ? where : undefined }),
  ]);

  return {
    lobbies,
    totalCount: filteredCount,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
    baseDomain,
    protocol,
  };
}

type LobbyRow = Awaited<ReturnType<typeof loader>>["lobbies"][number] & {
  domain: string;
};

export default function LobbiesPage() {
  const {
    lobbies,
    totalCount,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
    baseDomain,
    protocol,
  } = useLoaderData<typeof loader>();

  const rows: LobbyRow[] = useMemo(
    () =>
      lobbies.map((l) => ({
        ...l,
        domain:
          l.account.domains.length > 0
            ? l.account.domains.map((d) => d.domain).join(", ")
            : `${l.slug}.${baseDomain}`,
      })),
    [lobbies, baseDomain],
  );

  const columns = useMemo(
    (): ColumnDef<LobbyRow, any>[] => [
      {
        accessorKey: "name",
        header: createSortableHeader<LobbyRow>("Name"),
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="flex items-center gap-2">
              <span className="font-medium">{info.getValue() as string}</span>
              {row.isDefault && (
                <span className="px-1.5 py-0.5 text-xs rounded bg-(--color-brand-red-muted) text-(--color-brand-red)">
                  Default
                </span>
              )}
            </div>
          );
        },
      },
      {
        accessorFn: (row) => row.account.name,
        id: "account",
        header: "Account",
        cell: (info) => {
          const row = info.row.original;
          return (
            <Link
              to={`/accounts/${row.account.id}`}
              className="link-primary text-sm cursor-pointer"
            >
              {info.getValue() as string}
            </Link>
          );
        },
      },
      {
        accessorFn: (row) => row.account.users[0]?.user.email ?? "",
        id: "owner",
        header: "Owner",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {(info.getValue() as string) || "—"}
          </span>
        ),
      },
      {
        accessorKey: "slug",
        header: createSortableHeader<LobbyRow>("Slug"),
        cell: (info) => (
          <span className="text-theme-secondary font-mono text-sm">
            {info.getValue() as string}
          </span>
        ),
      },
      {
        accessorKey: "domain",
        header: "Domain",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {info.getValue() as string}
          </span>
        ),
        enableSorting: false,
      },
      {
        // Returns the same tokens as the faceted filter options so client-side
        // filtering matches on the cell value.
        accessorFn: (row) => (row.isPublished ? "published" : "draft"),
        id: "status",
        header: createSortableHeader<LobbyRow>("Status"),
        cell: (info) => (
          <span
            className={`px-2 py-1 text-xs rounded-full ${
              info.getValue() === "published"
                ? "bg-green-500/20 text-green-400"
                : "bg-yellow-500/20 text-yellow-400"
            }`}
          >
            {info.getValue() === "published" ? "Published" : "Draft"}
          </span>
        ),
      },
      {
        accessorKey: "accessPolicy",
        header: "Access",
        cell: (info) => {
          const row = info.row.original;
          const label =
            info.getValue() === "PUBLIC"
              ? row.passwordRequired
                ? "Password"
                : "Public"
              : info.getValue() === "EMAIL_REQUIRED"
                ? "Email Required"
                : info.getValue() === "INVITE_ONLY"
                  ? "Invite Only"
                  : info.getValue() === "REQUEST_ACCESS"
                    ? "Request Access"
                    : "Domain Allowlist";
          return (
            <span className="px-2 py-1 text-xs rounded-full bg-theme-tertiary text-theme-secondary">
              {label}
            </span>
          );
        },
        enableSorting: false,
      },
      {
        accessorFn: (row) => row._count.tracks,
        id: "tracks",
        header: "Tracks",
        cell: (info) => (
          <span className="text-theme-secondary">{info.getValue() as number}</span>
        ),
        enableSorting: false,
      },
      {
        accessorFn: (row) => row._count.lobbyUsers,
        id: "visitors",
        header: "Visitors",
        cell: (info) => (
          <span className="text-theme-secondary">{info.getValue() as number}</span>
        ),
        enableSorting: false,
      },
      createDateColumn<LobbyRow>("createdAt", "Created"),
      {
        id: "actions",
        header: "Actions",
        cell: (info) => {
          const row = info.row.original;
          const lobbyUrl = `${protocol}://${row.slug}.${baseDomain}`;
          return (
            <a
              href={lobbyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="link-primary transition text-sm cursor-pointer"
            >
              View
            </a>
          );
        },
        enableSorting: false,
      },
    ],
    [protocol, baseDomain],
  );

  const filterConfig: FilterConfig = {
    facetedFilters: [
      {
        columnId: "status",
        title: "Status",
        urlParam: "status",
        options: [
          { value: "published", label: "Published" },
          { value: "draft", label: "Draft" },
        ],
      },
    ],
  };

  return (
    <div className="container mx-auto px-4 py-8">
      <h2 className="text-2xl font-bold mb-8">
        Lobbies ({totalUnfiltered})
      </h2>

      <DataTable
        columns={columns}
        data={rows}
        isServerSide={isServerSide}
        totalItems={totalCount}
        pageCount={Math.ceil(totalCount / limit)}
        currentPage={page}
        pageSize={limit}
        searchPlaceholder="Search lobbies..."
        filterConfig={filterConfig}
        emptyMessage="No lobbies match your filters."
      />
    </div>
  );
}
