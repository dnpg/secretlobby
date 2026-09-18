import { useMemo } from "react";
import { useLoaderData, useNavigate } from "react-router";
import type { Route } from "./+types/_layout.feedback";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable, parsePositiveInt } from "@secretlobby/data-table";

export function meta() {
  return [{ title: "Feedback - Super Admin" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { getSession, requireAdminRole } = await import("@secretlobby/auth");
  const { getFeedbackWithPagination, getFeedbackStats } = await import(
    "~/models/feedback/queries.server"
  );

  const { session } = await getSession(request);
  requireAdminRole(session);

  const url = new URL(request.url);
  const status = (url.searchParams.get("status") || "ALL") as "ALL" | "PENDING" | "READ" | "ARCHIVED";
  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const pageSize = parsePositiveInt(url.searchParams.get("limit"), 20, 100);

  const [data, stats] = await Promise.all([
    getFeedbackWithPagination({ status, page, pageSize }),
    getFeedbackStats(),
  ]);

  return {
    feedback: data.feedback,
    pagination: data.pagination,
    stats,
    status,
    page,
    pageSize,
  };
}

type FeedbackRow = Awaited<ReturnType<typeof loader>>["feedback"][number];

const typeLabels: Record<string, { label: string; className: string }> = {
  BUG_REPORT: { label: "Bug Report", className: "bg-red-500/20 text-red-400 border-red-800" },
  FEATURE_REQUEST: { label: "Feature Request", className: "bg-blue-500/20 text-blue-400 border-blue-800" },
  GENERAL: { label: "General", className: "bg-gray-500/20 text-gray-400 border-gray-700" },
};

const statusLabels: Record<string, { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "bg-yellow-500/20 text-yellow-400 border-yellow-800" },
  READ: { label: "Read", className: "bg-blue-500/20 text-blue-400 border-blue-800" },
  ARCHIVED: { label: "Archived", className: "bg-gray-500/20 text-gray-400 border-gray-700" },
};

export default function FeedbackPage() {
  const { feedback, pagination, stats, status, page, pageSize } =
    useLoaderData<typeof loader>();
  const navigate = useNavigate();

  const filters = [
    { value: "ALL", label: "All", count: stats.total },
    { value: "PENDING", label: "Pending", count: stats.pending },
    { value: "READ", label: "Read", count: stats.read },
    { value: "ARCHIVED", label: "Archived", count: stats.archived },
  ];

  const columns = useMemo(
    (): ColumnDef<FeedbackRow, any>[] => [
      {
        accessorKey: "type",
        header: "Type",
        cell: (info) => {
          const value = info.getValue() as string;
          const variant = typeLabels[value] ?? typeLabels.GENERAL;
          return (
            <span className={`px-2 py-1 text-xs font-medium rounded border ${variant.className}`}>
              {variant.label}
            </span>
          );
        },
        enableSorting: false,
      },
      {
        accessorKey: "subject",
        header: "Subject",
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="text-sm">
              <div className="font-medium group-hover:text-(--color-brand-red) transition-colors flex items-center gap-2">
                {info.getValue() as string}
                {row._count.attachments > 0 && (
                  <span className="inline-flex items-center gap-1 text-xs text-theme-muted" title={`${row._count.attachments} attachment${row._count.attachments !== 1 ? "s" : ""}`}>
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="m18.375 12.739-7.693 7.693a4.5 4.5 0 0 1-6.364-6.364l10.94-10.94A3 3 0 1 1 19.5 7.372L8.552 18.32m.009-.01-.01.01m5.699-9.941-7.81 7.81a1.5 1.5 0 0 0 2.112 2.13" />
                    </svg>
                    {row._count.attachments}
                  </span>
                )}
              </div>
              <div className="text-xs text-theme-muted mt-0.5 line-clamp-1 max-w-xs">
                {row.message}
              </div>
            </div>
          );
        },
        enableSorting: false,
      },
      {
        id: "user",
        header: "User",
        accessorFn: (row) => row.user?.name ?? row.user?.email ?? "Unknown",
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="text-sm text-theme-secondary">
              <div>{row.user?.name || "Unknown"}</div>
              <div className="text-xs text-theme-muted">{row.user?.email}</div>
            </div>
          );
        },
        enableSorting: false,
      },
      {
        id: "account",
        header: "Account",
        accessorFn: (row) => row.account?.name ?? "Unknown",
        cell: (info) => (
          <span className="text-sm text-theme-secondary">
            {info.getValue() as string}
          </span>
        ),
        enableSorting: false,
      },
      {
        accessorKey: "createdAt",
        header: "Date",
        cell: (info) => (
          <span className="text-sm text-theme-secondary whitespace-nowrap">
            {new Date(info.getValue() as string).toISOString().slice(0, 10)}
          </span>
        ),
        enableSorting: false,
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: (info) => {
          const value = info.getValue() as string;
          const variant = statusLabels[value] ?? statusLabels.PENDING;
          return (
            <span className={`px-2 py-1 text-xs font-medium rounded border ${variant.className}`}>
              {variant.label}
            </span>
          );
        },
        enableSorting: false,
      },
    ],
    [],
  );

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold mb-2">User Feedback</h2>
            <p className="text-theme-secondary text-sm">
              Feedback submitted by users from the console app
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <StatCard title="Total Feedback" value={stats.total} />
          <StatCard title="Pending" value={stats.pending} variant="warning" />
          <StatCard title="Read" value={stats.read} />
          <StatCard title="Archived" value={stats.archived} variant="muted" />
        </div>

        <div>
          <div className="flex gap-2 mb-4 flex-wrap">
            {filters.map((f) => (
              <a
                key={f.value}
                href={`?status=${f.value}`}
                className={`px-3 py-1.5 text-sm font-medium rounded transition cursor-pointer ${
                  status === f.value
                    ? "bg-(--color-brand-red) text-white"
                    : "bg-theme-tertiary text-theme-primary hover:bg-theme-secondary"
                }`}
              >
                {f.label} ({f.count})
              </a>
            ))}
          </div>

          <DataTable
            columns={columns}
            data={feedback}
            isServerSide={true}
            totalItems={pagination.total}
            pageCount={pagination.totalPages}
            currentPage={page}
            pageSize={pageSize}
            enableSearch={false}
            emptyMessage="No feedback found"
            onRowClick={(row) => navigate(`/feedback/${row.id}`)}
          />
        </div>
      </div>
    </div>
  );
}

function StatCard({
  title,
  value,
  variant = "default",
}: {
  title: string;
  value: number;
  variant?: "default" | "warning" | "success" | "muted";
}) {
  const colors = {
    default: "bg-theme-card border-theme",
    warning: "bg-yellow-900/20 border-yellow-700",
    success: "bg-green-900/20 border-green-700",
    muted: "bg-theme-tertiary border-theme",
  };

  return (
    <div className={`rounded-xl p-6 border ${colors[variant]}`}>
      <h3 className="text-theme-secondary text-sm font-medium uppercase tracking-wider">{title}</h3>
      <p className="text-4xl font-bold mt-2">{value.toLocaleString()}</p>
    </div>
  );
}
