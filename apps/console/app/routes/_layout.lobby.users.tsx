import { useMemo } from "react";
import { Link, useLoaderData, redirect } from "react-router";
import type { Route } from "./+types/_layout.lobby.users";
import type { ColumnDef } from "@tanstack/react-table";
import type { Prisma } from "@secretlobby/db";
import {
  DataTable,
  createSortableHeader,
  createDateColumn,
  createBadgeColumn,
  type FilterConfig,
  parsePositiveInt,
  parseEnumList,
} from "@secretlobby/data-table";

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Visitors — Admin` }];
}

const CLIENT_SIDE_LIMIT = 200;
const EXPORT_FORMATS = new Set(["csv", "xlsx"]);

function fmtIso(d: Date | null | undefined): string {
  if (!d) return "";
  return new Date(d).toISOString();
}

function csvEscape(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "string" ? v : String(v);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { getLobbyById } = await import("~/models/queries/lobby.server");
  const { prisma } = await import("@secretlobby/db");

  const { lobby: lobbySummary } = await requireLobbyPermission(
    request,
    params.lobbyId,
    "canViewLobby",
  );

  const lobby = await getLobbyById(lobbySummary.id);
  if (!lobby) throw redirect("/lobbies");
  const lobbyId = lobby.id;

  const url = new URL(request.url);
  const format = url.searchParams.get("format") || "";

  if (EXPORT_FORMATS.has(format)) {
    const { exportLobbyUsers } = await import("~/models/queries/lobby-users.server");
    const search = (url.searchParams.get("search") || "").trim();
    const rows = await exportLobbyUsers(lobbyId, { search });

    const headers = [
      "Email", "Status", "Google", "Invited By", "Invited At",
      "Magic Link Sent At", "First Login At", "Last Login Attempt",
      "Created At", "Updated At", "Tracks Listened",
    ];

    const safeSlug = (lobby.slug || lobbyId).replace(/[^a-z0-9_-]/gi, "");
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === "csv") {
      const lines: string[] = [];
      lines.push(headers.map(csvEscape).join(","));
      for (const r of rows) {
        lines.push(
          [
            r.email, r.status, r.googleSub ? "Yes" : "No",
            r.invitedByEmail ?? "", fmtIso(r.invitedAt),
            fmtIso(r.magicLinkSentAt), fmtIso(r.firstLoginAt),
            fmtIso(r.lastSeenAt), fmtIso(r.createdAt),
            fmtIso(r.updatedAt), r.tracksListened,
          ].map(csvEscape).join(","),
        );
      }
      const body = lines.join("\r\n") + "\r\n";
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="lobby-users-${safeSlug}-${dateStamp}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "xlsx") {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("Lobby Users");
      sheet.addRow(headers);
      sheet.getRow(1).font = { bold: true };
      sheet.views = [{ state: "frozen", ySplit: 1 }];

      for (const r of rows) {
        sheet.addRow([
          r.email, r.status, r.googleSub ? "Yes" : "No",
          r.invitedByEmail ?? "", r.invitedAt ?? null,
          r.magicLinkSentAt ?? null, r.firstLoginAt ?? null,
          r.lastSeenAt ?? null, r.createdAt ?? null,
          r.updatedAt ?? null, r.tracksListened,
        ]);
      }

      sheet.columns = [
        { width: 32 }, { width: 10 }, { width: 8 }, { width: 28 },
        { width: 22 }, { width: 22 }, { width: 22 }, { width: 22 },
        { width: 22 }, { width: 22 }, { width: 14 },
      ];

      const buffer = await workbook.xlsx.writeBuffer();
      return new Response(new Uint8Array(buffer as ArrayBuffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="lobby-users-${safeSlug}-${dateStamp}.xlsx"`,
          "Cache-Control": "no-store",
        },
      });
    }
  }

  const totalUnfiltered = await prisma.lobbyUser.count({ where: { lobbyId } });
  const isServerSide = totalUnfiltered > CLIENT_SIDE_LIMIT;

  const search = (url.searchParams.get("search") || "").trim();
  const statusFilter = url.searchParams.get("status") || "";
  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 25, 100);
  const sortBy = url.searchParams.get("sortBy") || "";
  const sortOrder = url.searchParams.get("sortOrder") === "asc" ? "asc" : "desc";

  const where: Prisma.LobbyUserWhereInput = { lobbyId };
  if (search) {
    where.email = { contains: search.toLowerCase(), mode: "insensitive" };
  }
  if (statusFilter) {
    const statuses = parseEnumList(statusFilter, [
      "REQUESTED",
      "PENDING",
      "ACTIVE",
      "DENIED",
    ] as const);
    if (statuses.length > 0) where.status = { in: statuses };
  }

  const orderByMap: Record<string, Prisma.LobbyUserOrderByWithRelationInput> = {
    email: { email: sortOrder },
    status: { status: sortOrder },
    createdAt: { createdAt: sortOrder },
    updatedAt: { updatedAt: sortOrder },
    firstLoginAt: { firstLoginAt: sortOrder },
    lastSeenAt: { lastSeenAt: sortOrder },
  };
  const orderBy = sortBy && orderByMap[sortBy]
    ? orderByMap[sortBy]
    : [{ status: "asc" as const }, { createdAt: "desc" as const }];

  const take = isServerSide ? limit : undefined;
  const skip = isServerSide ? (page - 1) * limit : undefined;

  const selectFields = {
    id: true,
    email: true,
    status: true,
    googleSub: true,
    invitedByUserId: true,
    invitedAt: true,
    magicLinkSentAt: true,
    firstLoginAt: true,
    lastSeenAt: true,
    createdAt: true,
    updatedAt: true,
    invitedBy: { select: { email: true } },
  } as const;

  const [rows, totalFiltered] = await Promise.all([
    prisma.lobbyUser.findMany({
      where,
      take,
      skip,
      orderBy,
      select: selectFields,
    }),
    prisma.lobbyUser.count({ where }),
  ]);

  const ids = rows.map((r) => r.id);
  const playCounts = new Map<string, number>();
  if (ids.length > 0) {
    const grouped = await prisma.analyticsEvent.groupBy({
      by: ["lobbyUserId"],
      where: { lobbyId, eventType: "audio_play", lobbyUserId: { in: ids } },
      _count: { _all: true },
    });
    for (const g of grouped) {
      if (g.lobbyUserId) playCounts.set(g.lobbyUserId, g._count._all);
    }
  }

  const visitors = rows.map((r) => ({
    id: r.id,
    email: r.email,
    status: r.status,
    googleSub: r.googleSub,
    invitedByEmail: r.invitedBy?.email ?? null,
    invitedAt: r.invitedAt,
    magicLinkSentAt: r.magicLinkSentAt,
    firstLoginAt: r.firstLoginAt,
    lastSeenAt: r.lastSeenAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    tracksListened: playCounts.get(r.id) ?? 0,
  }));

  return {
    lobby: { id: lobby.id, name: lobby.name, slug: lobby.slug },
    visitors,
    totalFiltered,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
    search,
  };
}

function GoogleIcon() {
  return (
    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" aria-label="Google" role="img">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.56c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.76c-.99.66-2.25 1.05-3.72 1.05-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.1A6.6 6.6 0 0 1 5.5 12c0-.73.13-1.44.34-2.1V7.07H2.18A11 11 0 0 0 1 12c0 1.78.43 3.46 1.18 4.93l3.66-2.83z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84C6.71 7.3 9.14 5.38 12 5.38z" />
    </svg>
  );
}

interface VisitorRow {
  id: string;
  email: string;
  status: string;
  googleSub: string | null;
  invitedByEmail: string | null;
  invitedAt: Date | string | null;
  magicLinkSentAt: Date | string | null;
  firstLoginAt: Date | string | null;
  lastSeenAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  tracksListened: number;
}

// All four LobbyUserStatus values — a request-access lobby's visitor list
// contains REQUESTED and DENIED rows, which would otherwise render unstyled
// and be missing from the status filter.
const STATUS_COLORS: Record<string, string> = {
  ACTIVE: "bg-green-500/10 text-green-400 border border-green-500/30",
  PENDING: "bg-yellow-500/10 text-yellow-400 border border-yellow-500/30",
  REQUESTED: "bg-blue-500/10 text-blue-400 border border-blue-500/30",
  DENIED: "bg-red-500/10 text-red-400 border border-red-500/30",
};

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PENDING: "Pending",
  REQUESTED: "Requested",
  DENIED: "Denied",
};

const statusFilterConfig: FilterConfig = {
  facetedFilters: [
    {
      columnId: "status",
      title: "Status",
      urlParam: "status",
      options: [
        { label: "Active", value: "ACTIVE" },
        { label: "Pending", value: "PENDING" },
        { label: "Requested", value: "REQUESTED" },
        { label: "Denied", value: "DENIED" },
      ],
    },
  ],
};

export default function LobbyUsersPage() {
  const { lobby, visitors, totalFiltered, page, limit, isServerSide, search } =
    useLoaderData<typeof loader>();

  const columns = useMemo<ColumnDef<VisitorRow, any>[]>(
    () => [
      {
        accessorKey: "email",
        header: createSortableHeader<VisitorRow>("Email"),
        enableGlobalFilter: true,
        cell: ({ getValue }) => (
          <span className="font-mono text-xs break-all">{getValue() as string}</span>
        ),
      },
      createBadgeColumn<VisitorRow>("status", "Status", {
        sortable: true,
        colorMap: STATUS_COLORS,
        variants: {
          ACTIVE: { label: "Active", className: STATUS_COLORS.ACTIVE },
          PENDING: { label: "Pending", className: STATUS_COLORS.PENDING },
          REQUESTED: { label: "Requested", className: STATUS_COLORS.REQUESTED },
          DENIED: { label: "Denied", className: STATUS_COLORS.DENIED },
        },
      }),
      {
        accessorKey: "googleSub",
        header: "Google",
        enableSorting: false,
        cell: ({ getValue }) =>
          getValue() ? (
            <span title="Signed in with Google" className="inline-flex">
              <GoogleIcon />
            </span>
          ) : (
            <span className="text-theme-muted text-xs">{"—"}</span>
          ),
      },
      {
        accessorKey: "invitedByEmail",
        header: "Invited By",
        enableSorting: false,
        cell: ({ getValue }) => (
          <span className="text-xs text-theme-muted break-all">
            {(getValue() as string) || "—"}
          </span>
        ),
      },
      createDateColumn<VisitorRow>("createdAt", "Created", { sortable: true }),
      createDateColumn<VisitorRow>("updatedAt", "Updated", { sortable: true }),
      createDateColumn<VisitorRow>("firstLoginAt", "First Login", { sortable: true }),
      createDateColumn<VisitorRow>("lastSeenAt", "Last Login Attempt", { sortable: true }),
      {
        accessorKey: "tracksListened",
        header: createSortableHeader<VisitorRow>("Tracks"),
        cell: ({ getValue }) => (
          <span className="tabular-nums text-right block">{getValue() as number}</span>
        ),
      },
    ],
    [],
  );

  const exportHref = (fmt: "csv" | "xlsx") => {
    const params = new URLSearchParams();
    params.set("format", fmt);
    if (search) params.set("search", search);
    return `?${params.toString()}`;
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold">Visitors</h2>
          <p className="text-sm text-theme-secondary mt-1">
            Everyone who's signed in to <span className="font-medium">{lobby.name}</span>{" "}
            via magic link or Google. Anonymous (password-only) visitors aren't tracked here.
          </p>
        </div>
      </div>

      <DataTable<VisitorRow, unknown>
        columns={columns}
        data={visitors as VisitorRow[]}
        isServerSide={isServerSide}
        totalItems={totalFiltered}
        pageCount={Math.max(1, Math.ceil(totalFiltered / limit))}
        currentPage={page}
        pageSize={limit}
        searchPlaceholder="Search by email..."
        filterConfig={statusFilterConfig}
        emptyMessage={search ? `No visitors match "${search}".` : "No visitors have signed in yet."}
        toolbarActions={
          <>
            <Link
              to={exportHref("csv")}
              reloadDocument
              className="px-3 py-2 text-sm btn-secondary rounded-lg transition cursor-pointer"
            >
              Export CSV
            </Link>
            <Link
              to={exportHref("xlsx")}
              reloadDocument
              className="px-3 py-2 text-sm btn-secondary rounded-lg transition cursor-pointer"
            >
              Export XLSX
            </Link>
          </>
        }
      />
    </div>
  );
}
