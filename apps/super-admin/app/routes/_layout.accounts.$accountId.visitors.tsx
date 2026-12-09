import { useState, useMemo } from "react";
import { useLoaderData } from "react-router";
import type { Route } from "./+types/_layout.accounts.$accountId.visitors";
import { requireAdminSession } from "~/lib/auth.server";
import { prisma } from "@secretlobby/db";
import {
  useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  flexRender,
  createColumnHelper,
  type ColumnFiltersState,
  type SortingState,
} from "@tanstack/react-table";

export function meta() {
  return [{ title: "Account Visitors - Super Admin" }];
}

export async function loader({ params, request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const { accountId } = params;

  const viewers = await prisma.lobbyUser.findMany({
    where: { lobby: { accountId } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      email: true,
      status: true,
      firstLoginAt: true,
      lastSeenAt: true,
      invitedAt: true,
      createdAt: true,
      lobby: {
        select: { id: true, name: true, slug: true },
      },
    },
  });

  return { viewers };
}

type VisitorRow = Awaited<ReturnType<typeof loader>>["viewers"][number];

const columnHelper = createColumnHelper<VisitorRow>();

export default function AccountVisitors() {
  const { viewers } = useLoaderData<typeof loader>();

  const [globalFilter, setGlobalFilter] = useState("");
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [sorting, setSorting] = useState<SortingState>([]);

  const statusFilter =
    (columnFilters.find((f) => f.id === "status")?.value as string) ?? "all";

  const columns = useMemo(
    () => [
      columnHelper.accessor("email", {
        header: "Email",
        cell: (info) => (
          <span className="font-medium">{info.getValue()}</span>
        ),
      }),
      columnHelper.accessor((row) => row.lobby.name, {
        id: "lobby",
        header: "Lobby",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {info.getValue()}
          </span>
        ),
      }),
      columnHelper.accessor("status", {
        header: "Status",
        cell: (info) => (
          <span
            className={`px-2 py-1 text-xs rounded-full ${
              info.getValue() === "ACTIVE"
                ? "bg-green-500/20 text-green-400"
                : "bg-yellow-500/20 text-yellow-400"
            }`}
          >
            {info.getValue()}
          </span>
        ),
        filterFn: (row, _columnId, filterValue) => {
          if (filterValue === "all") return true;
          return row.original.status === filterValue;
        },
      }),
      columnHelper.accessor("firstLoginAt", {
        header: "First Login",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {info.getValue()
              ? new Date(info.getValue()!).toLocaleString()
              : "Never"}
          </span>
        ),
        enableGlobalFilter: false,
      }),
      columnHelper.accessor("lastSeenAt", {
        header: "Last Seen",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {info.getValue()
              ? new Date(info.getValue()!).toLocaleString()
              : "—"}
          </span>
        ),
        enableGlobalFilter: false,
      }),
      columnHelper.accessor("createdAt", {
        header: "Added",
        cell: (info) => (
          <span className="text-theme-secondary text-sm">
            {new Date(info.getValue()).toLocaleDateString()}
          </span>
        ),
        enableGlobalFilter: false,
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: viewers,
    columns,
    state: { globalFilter, columnFilters, sorting },
    onGlobalFilterChange: setGlobalFilter,
    onColumnFiltersChange: setColumnFilters,
    onSortingChange: setSorting,
    globalFilterFn: (row, _columnId, filterValue) => {
      const search = filterValue.toLowerCase();
      const r = row.original;
      return (
        r.email.toLowerCase().includes(search) ||
        r.lobby.name.toLowerCase().includes(search)
      );
    },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: {
      pagination: { pageSize: 25 },
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold">
          Visitors ({table.getFilteredRowModel().rows.length})
        </h3>
      </div>

      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3">
        <input
          type="text"
          value={globalFilter}
          onChange={(e) => setGlobalFilter(e.target.value)}
          placeholder="Search by email or lobby…"
          className="input w-full sm:w-80"
        />

        <div className="flex items-center gap-1.5">
          {(["all", "ACTIVE", "PENDING"] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() =>
                setColumnFilters((prev) => {
                  const next = prev.filter((f) => f.id !== "status");
                  if (value !== "all") next.push({ id: "status", value });
                  return next;
                })
              }
              className={`px-3 py-1.5 text-sm rounded-lg transition cursor-pointer ${
                statusFilter === value
                  ? "bg-(--color-brand-red-muted) text-(--color-brand-red) font-medium"
                  : "text-theme-secondary hover:text-theme-primary hover:bg-theme-tertiary"
              }`}
            >
              {value === "all" ? "All" : value.charAt(0) + value.slice(1).toLowerCase()}
            </button>
          ))}
        </div>
      </div>

      {viewers.length > 0 ? (
        <>
          <div className="card overflow-hidden">
            <table className="table-theme">
              <thead>
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        onClick={header.column.getToggleSortingHandler()}
                        className={
                          header.column.getCanSort()
                            ? "cursor-pointer select-none"
                            : ""
                        }
                      >
                        <div className="flex items-center gap-1">
                          {flexRender(
                            header.column.columnDef.header,
                            header.getContext(),
                          )}
                          {{ asc: " ↑", desc: " ↓" }[
                            header.column.getIsSorted() as string
                          ] ?? null}
                        </div>
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id}>
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
                {table.getRowModel().rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={columns.length}
                      className="text-center py-8 text-theme-secondary"
                    >
                      No visitors match your filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {table.getPageCount() > 1 && (
            <div className="flex items-center justify-between mt-4 text-sm text-theme-secondary">
              <span>
                Page {table.getState().pagination.pageIndex + 1} of{" "}
                {table.getPageCount()}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => table.previousPage()}
                  disabled={!table.getCanPreviousPage()}
                  className="px-3 py-1.5 rounded-lg bg-theme-tertiary hover:bg-theme-secondary disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => table.nextPage()}
                  disabled={!table.getCanNextPage()}
                  className="px-3 py-1.5 rounded-lg bg-theme-tertiary hover:bg-theme-secondary disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="card p-12 text-center">
          <p className="text-theme-secondary">No visitors yet.</p>
        </div>
      )}
    </div>
  );
}
