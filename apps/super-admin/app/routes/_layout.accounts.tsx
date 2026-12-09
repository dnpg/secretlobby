import { useMemo } from "react";
import { useLoaderData, Link } from "react-router";
import type { Route } from "./+types/_layout.accounts";
import { requireAdminSession } from "~/lib/auth.server";
import { prisma } from "@secretlobby/db";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  createSortableHeader,
  createDateColumn,
  createBadgeColumn,
  parsePositiveInt,
  parseEnumList,
} from "@secretlobby/data-table";

const CLIENT_SIDE_LIMIT = 200;

export function meta() {
  return [{ title: "Accounts - Super Admin" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const url = new URL(request.url);
  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";
  const consoleDomain = process.env.CONSOLE_DOMAIN || `console.${baseDomain}`;
  const hostname = request.headers.get("host") || url.hostname;
  const isLocalDev = hostname.includes("localhost") || hostname.includes(".local");
  const protocol = isLocalDev ? "http" : "https";

  const totalUnfiltered = await prisma.account.count();
  const isServerSide = totalUnfiltered > CLIENT_SIDE_LIMIT;

  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 25, 100);
  const search = url.searchParams.get("search") || "";
  const sortBy = url.searchParams.get("sortBy") || "createdAt";
  const sortOrder = url.searchParams.get("sortOrder") || "desc";
  const tierFilter = url.searchParams.get("tier") || "";

  const where: any = { AND: [] as any[] };

  if (search) {
    where.AND.push({
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        { slug: { contains: search, mode: "insensitive" } },
        {
          users: {
            some: {
              role: "OWNER",
              user: { email: { contains: search, mode: "insensitive" } },
            },
          },
        },
      ],
    });
  }

  if (tierFilter) {
    // Straight from the query string: an unknown value reaches Prisma as an
    // invalid enum member and 500s the page instead of returning nothing.
    const tiers = parseEnumList(tierFilter, [
      "FREE",
      "STARTER",
      "PRO",
      "ENTERPRISE",
    ] as const);
    if (tiers.length > 0) where.AND.push({ subscriptionTier: { in: tiers } });
  }

  if (where.AND.length === 0) delete where.AND;

  const orderBy: any = {};
  const sortableFields = ["name", "slug", "createdAt", "subscriptionTier"];
  if (sortableFields.includes(sortBy)) {
    orderBy[sortBy] = sortOrder === "asc" ? "asc" : "desc";
  } else {
    orderBy.createdAt = "desc";
  }

  const include = {
    _count: {
      select: {
        users: true,
        lobbies: true,
      },
    },
    users: {
      where: { role: "OWNER" as const },
      take: 1,
      select: {
        user: { select: { email: true } },
      },
    },
  };

  const [accounts, filteredCount] = await Promise.all([
    prisma.account.findMany({
      where: where.AND ? where : undefined,
      orderBy,
      ...(isServerSide ? { take: limit, skip: (page - 1) * limit } : {}),
      include,
    }),
    prisma.account.count({ where: where.AND ? where : undefined }),
  ]);

  return {
    accounts,
    totalCount: filteredCount,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
    consoleDomain,
    protocol,
  };
}

type AccountRow = Awaited<ReturnType<typeof loader>>["accounts"][number];

export default function AccountsPage() {
  const {
    accounts,
    totalCount,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
    consoleDomain,
    protocol,
  } = useLoaderData<typeof loader>();

  const columns = useMemo(
    (): ColumnDef<AccountRow, any>[] => [
      {
        accessorKey: "name",
        header: createSortableHeader<AccountRow>("Name"),
        cell: (info) => {
          const row = info.row.original;
          return (
            <Link
              to={`/accounts/${row.id}`}
              className="link-primary font-medium cursor-pointer"
            >
              {info.getValue() as string}
            </Link>
          );
        },
      },
      {
        accessorFn: (row) => row.users[0]?.user.email ?? "",
        id: "owner",
        header: "Owner",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {(info.getValue() as string) || "—"}
          </span>
        ),
      },
      createBadgeColumn<AccountRow>("subscriptionTier", "Tier", {
        variants: {
          FREE: { label: "Free", className: "bg-theme-tertiary text-theme-secondary" },
          PRO: { label: "Pro", className: "bg-blue-500/20 text-blue-400" },
          ENTERPRISE: { label: "Enterprise", className: "bg-purple-500/20 text-purple-400" },
        },
      }),
      {
        accessorFn: (row) => row._count.users,
        id: "users",
        header: "Users",
        cell: (info) => (
          <span className="text-theme-secondary">{info.getValue() as number}</span>
        ),
        enableSorting: false,
      },
      {
        accessorFn: (row) => row._count.lobbies,
        id: "lobbies",
        header: "Lobbies",
        cell: (info) => (
          <span className="text-theme-secondary">{info.getValue() as number}</span>
        ),
        enableSorting: false,
      },
      createDateColumn<AccountRow>("createdAt", "Created"),
      {
        id: "actions",
        header: "Actions",
        cell: () => {
          const consoleUrl = `${protocol}://${consoleDomain}`;
          return (
            <a
              href={consoleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm text-theme-secondary hover:text-theme-primary transition cursor-pointer"
              title="Open Console"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10.5 6h9.75M10.5 6a1.5 1.5 0 11-3 0m3 0a1.5 1.5 0 10-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-9.75 0h9.75" />
              </svg>
            </a>
          );
        },
        enableSorting: false,
      },
    ],
    [protocol, consoleDomain],
  );

  const filterConfig = {
    facetedFilters: [
      {
        columnId: "subscriptionTier",
        title: "Tier",
        urlParam: "tier",
        options: [
          { value: "FREE", label: "Free" },
          { value: "PRO", label: "Pro" },
          { value: "ENTERPRISE", label: "Enterprise" },
        ],
      },
    ],
  };

  return (
    <div className="container mx-auto px-4 py-8">
      <h2 className="text-2xl font-bold mb-8">Accounts ({totalUnfiltered})</h2>

      <DataTable
        columns={columns}
        data={accounts}
        isServerSide={isServerSide}
        totalItems={totalCount}
        pageCount={Math.ceil(totalCount / limit)}
        currentPage={page}
        pageSize={limit}
        searchPlaceholder="Search accounts..."
        filterConfig={filterConfig}
      />
    </div>
  );
}
