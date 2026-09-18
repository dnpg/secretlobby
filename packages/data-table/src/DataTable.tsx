import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useNavigation, useSearchParams } from "react-router";
import {
  useReactTable,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  getPaginationRowModel,
  flexRender,
  type ColumnDef,
  type SortingState,
  type ColumnFiltersState,
  type RowSelectionState,
  type PaginationState,
  type FilterFn,
  type Row,
} from "@tanstack/react-table";
import { DataTableToolbar, type FilterConfig } from "./DataTableToolbar";
import { DataTablePagination } from "./DataTablePagination";

interface DataTableProps<TData, TValue> {
  columns: ColumnDef<TData, TValue>[];
  data: TData[];
  filterConfig?: FilterConfig;
  isServerSide?: boolean;
  totalItems?: number;
  pageCount?: number;
  currentPage?: number;
  pageSize?: number;
  isLoading?: boolean;
  enableRowSelection?: boolean;
  toolbarActions?: React.ReactNode;
  searchPlaceholder?: string;
  enableSearch?: boolean;
  emptyMessage?: string;
  /** Accessible name for the table, e.g. "Team members". */
  ariaLabel?: string;
  onRowClick?: (row: TData) => void;
}

export function DataTable<TData, TValue>({
  columns,
  data,
  filterConfig,
  isServerSide = false,
  totalItems,
  pageCount: serverPageCount,
  currentPage: serverCurrentPage,
  pageSize: serverPageSize,
  isLoading: isLoadingProp,
  enableRowSelection = false,
  toolbarActions,
  searchPlaceholder = "Search…",
  enableSearch = true,
  emptyMessage = "No results found.",
  ariaLabel,
  onRowClick,
}: DataTableProps<TData, TValue>) {
  const navigation = useNavigation();
  const isNavigating = navigation.state === "loading";
  const isLoading = isLoadingProp ?? (isServerSide && isNavigating);
  const [searchParams, setSearchParams] = useSearchParams({});
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const urlSearch = searchParams.get("search") ?? "";
  const urlSortBy = searchParams.get("sortBy") ?? "";
  const urlSortOrder = searchParams.get("sortOrder") ?? "desc";
  const urlSearchColumn = searchParams.get("searchColumn") ?? "";
  const urlPage = Number(searchParams.get("page")) || 1;
  const urlLimit = Number(searchParams.get("limit")) || 25;

  const [clientSearch, setClientSearch] = useState("");
  const [clientSearchColumn, setClientSearchColumn] = useState("");
  const [clientSorting, setClientSorting] = useState<SortingState>([]);
  const [clientColumnFilters, setClientColumnFilters] = useState<ColumnFiltersState>([]);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  // Client-mode pagination lives in React state: the URL is only rewritten with
  // `history.replaceState` (to keep a shareable link without a re-render), which
  // `useSearchParams` never observes, so it cannot drive the table.
  const [clientPagination, setClientPagination] = useState<PaginationState>({
    pageIndex: urlPage - 1,
    pageSize: urlLimit,
  });

  const searchValue = isServerSide ? urlSearch : clientSearch;
  const searchColumn = isServerSide ? urlSearchColumn : clientSearchColumn;

  // --- URL helpers ---

  const updateServerParams = useCallback(
    (updates: Record<string, string | null>, resetPage = false) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (resetPage) next.set("page", "1");
        for (const [k, v] of Object.entries(updates)) {
          if (v === null || v === "") {
            next.delete(k);
          } else {
            next.set(k, v);
          }
        }
        return next;
      });
    },
    [setSearchParams],
  );

  const updateClientParams = useCallback(
    (updates: Record<string, string | null>, resetPage = false) => {
      if (resetPage) setClientPagination((p) => ({ ...p, pageIndex: 0 }));
      const url = new URL(window.location.href);
      if (resetPage) url.searchParams.set("page", "1");
      for (const [k, v] of Object.entries(updates)) {
        if (v === null || v === "") {
          url.searchParams.delete(k);
        } else {
          url.searchParams.set(k, v);
        }
      }
      window.history.replaceState(null, "", url.toString());
    },
    [],
  );

  // --- Search ---

  const handleSearchChange = useCallback(
    (value: string) => {
      if (isServerSide) {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
          updateServerParams({ search: value || null }, true);
        }, 500);
      } else {
        setClientSearch(value);
        updateClientParams({ search: value || null }, true);
      }
    },
    [isServerSide, updateServerParams, updateClientParams],
  );

  const handleSearchColumnChange = useCallback(
    (column: string) => {
      if (isServerSide) {
        updateServerParams({ searchColumn: column || null }, true);
      } else {
        setClientSearchColumn(column);
        updateClientParams({ searchColumn: column || null }, true);
      }
    },
    [isServerSide, updateServerParams, updateClientParams],
  );

  // --- Faceted filters ---

  const facetedFilterValues = useMemo(() => {
    const values: Record<string, Set<string>> = {};
    if (!filterConfig?.facetedFilters) return values;

    for (const filter of filterConfig.facetedFilters) {
      const paramName = filter.urlParam ?? filter.columnId;
      if (isServerSide) {
        const raw = searchParams.get(paramName);
        values[filter.columnId] = raw ? new Set(raw.split(",")) : new Set();
      } else {
        const colFilter = clientColumnFilters.find((f) => f.id === filter.columnId);
        values[filter.columnId] = colFilter
          ? new Set(colFilter.value as string[])
          : new Set();
      }
    }
    return values;
  }, [filterConfig, isServerSide, searchParams, clientColumnFilters]);

  const handleFacetedFilterChange = useCallback(
    (columnId: string, selected: Set<string>) => {
      const paramName =
        filterConfig?.facetedFilters?.find((f) => f.columnId === columnId)?.urlParam ?? columnId;

      if (isServerSide) {
        updateServerParams(
          { [paramName]: selected.size > 0 ? Array.from(selected).join(",") : null },
          true,
        );
      } else {
        setClientColumnFilters((prev) => {
          const next = prev.filter((f) => f.id !== columnId);
          if (selected.size > 0) {
            next.push({ id: columnId, value: Array.from(selected) });
          }
          return next;
        });
        updateClientParams(
          { [paramName]: selected.size > 0 ? Array.from(selected).join(",") : null },
          true,
        );
      }
    },
    [isServerSide, filterConfig, updateServerParams, updateClientParams],
  );

  const hasActiveFilters = useMemo(() => {
    if (searchValue) return true;
    return Object.values(facetedFilterValues).some((s) => s.size > 0);
  }, [searchValue, facetedFilterValues]);

  const handleResetFilters = useCallback(() => {
    const resets: Record<string, null> = { search: null, searchColumn: null };
    filterConfig?.facetedFilters?.forEach((f) => {
      resets[f.urlParam ?? f.columnId] = null;
    });

    if (isServerSide) {
      updateServerParams(resets, true);
    } else {
      setClientSearch("");
      setClientSearchColumn("");
      setClientColumnFilters([]);
      updateClientParams(resets, true);
    }
  }, [isServerSide, filterConfig, updateServerParams, updateClientParams]);

  // --- Sorting ---

  const sorting: SortingState = isServerSide
    ? urlSortBy ? [{ id: urlSortBy, desc: urlSortOrder === "desc" }] : []
    : clientSorting;

  const handleSortingChange = useCallback(
    (updaterOrValue: SortingState | ((old: SortingState) => SortingState)) => {
      const newSorting =
        typeof updaterOrValue === "function" ? updaterOrValue(sorting) : updaterOrValue;

      if (isServerSide) {
        updateServerParams(
          newSorting.length > 0
            ? { sortBy: newSorting[0].id, sortOrder: newSorting[0].desc ? "desc" : "asc" }
            : { sortBy: null, sortOrder: null },
        );
      } else {
        setClientSorting(newSorting);
        updateClientParams(
          newSorting.length > 0
            ? { sortBy: newSorting[0].id, sortOrder: newSorting[0].desc ? "desc" : "asc" }
            : { sortBy: null, sortOrder: null },
        );
      }
    },
    [isServerSide, sorting, updateServerParams, updateClientParams],
  );

  // --- Global filter that respects searchColumns config ---

  const activeSearchColumns = useMemo(() => {
    const col = isServerSide ? urlSearchColumn : clientSearchColumn;
    if (col) return [col];
    return filterConfig?.searchColumns?.map((c) => c.value);
  }, [isServerSide, urlSearchColumn, clientSearchColumn, filterConfig?.searchColumns]);

  const globalFilterFn = useCallback(
    (row: Row<TData>, _columnId: string, filterValue: string) => {
      const search = String(filterValue).toLowerCase();
      if (!search) return true;

      if (activeSearchColumns && activeSearchColumns.length > 0) {
        return activeSearchColumns.some((colId) => {
          const value = row.getValue(colId);
          return String(value ?? "").toLowerCase().includes(search);
        });
      }

      return row.getAllCells().some((cell) => {
        if (cell.column.columnDef.enableGlobalFilter === false) return false;
        const value = cell.getValue();
        return String(value ?? "").toLowerCase().includes(search);
      });
    },
    [activeSearchColumns],
  );

  // --- Faceted filter fn ---

  // Faceted filters set the column filter to an array of selected tokens. None
  // of TanStack's built-in filter fns compare a scalar cell against an array
  // (the auto-picked `weakEquals` always returns false), so columns targeted by
  // a faceted filter get this one unless they declare their own.
  const facetedFilterFn: FilterFn<TData> = useCallback((row, columnId, filterValue) => {
    if (!Array.isArray(filterValue) || filterValue.length === 0) return true;
    return filterValue.map(String).includes(String(row.getValue(columnId)));
  }, []);

  const facetedColumnIds = useMemo(
    () => new Set(filterConfig?.facetedFilters?.map((f) => f.columnId) ?? []),
    [filterConfig],
  );

  // --- Row selection column ---

  const selectionColumn: ColumnDef<TData, unknown> = useMemo(
    () => ({
      id: "__select",
      header: ({ table }) => (
        <input
          type="checkbox"
          aria-label="Select all rows on this page"
          checked={table.getIsAllPageRowsSelected()}
          onChange={table.getToggleAllPageRowsSelectedHandler()}
          className="cursor-pointer accent-(--color-brand-red)"
        />
      ),
      cell: ({ row }) => (
        <input
          type="checkbox"
          aria-label={`Select row ${row.index + 1}`}
          checked={row.getIsSelected()}
          onChange={row.getToggleSelectedHandler()}
          className="cursor-pointer accent-(--color-brand-red)"
        />
      ),
      enableSorting: false,
      enableGlobalFilter: false,
      size: 40,
    }),
    [],
  );

  const allColumns = useMemo(() => {
    const withFilterFns = (columns as ColumnDef<TData, unknown>[]).map((col) => {
      const id = col.id ?? ("accessorKey" in col ? String(col.accessorKey) : undefined);
      if (!id || col.filterFn || !facetedColumnIds.has(id)) return col;
      return { ...col, filterFn: facetedFilterFn as FilterFn<TData> };
    });

    return enableRowSelection
      ? [selectionColumn, ...withFilterFns]
      : withFilterFns;
  }, [enableRowSelection, selectionColumn, columns, facetedColumnIds, facetedFilterFn]);

  // --- Table instance ---

  const table = useReactTable({
    data,
    columns: allColumns,
    state: {
      sorting,
      globalFilter: isServerSide ? undefined : clientSearch,
      columnFilters: isServerSide ? undefined : clientColumnFilters,
      rowSelection,
      ...(isServerSide
        ? { pagination: { pageIndex: 0, pageSize: data.length || 25 } }
        : { pagination: clientPagination }),
    },
    onSortingChange: handleSortingChange as never,
    onPaginationChange: isServerSide ? undefined : setClientPagination,
    onRowSelectionChange: enableRowSelection ? setRowSelection : undefined,
    globalFilterFn,
    enableRowSelection,

    ...(isServerSide
      ? {
          manualPagination: true,
          manualSorting: true,
          manualFiltering: true,
          pageCount: serverPageCount ?? -1,
        }
      : {
          getFilteredRowModel: getFilteredRowModel(),
          getSortedRowModel: getSortedRowModel(),
          getPaginationRowModel: getPaginationRowModel(),
        }),

    getCoreRowModel: getCoreRowModel(),
  });

  // --- Derived pagination values ---

  const effectiveCurrentPage = isServerSide
    ? (serverCurrentPage ?? urlPage)
    : table.getState().pagination.pageIndex + 1;
  const effectivePageCount = isServerSide
    ? (serverPageCount ?? 1)
    : table.getPageCount();
  const effectivePageSize = isServerSide
    ? (serverPageSize ?? urlLimit)
    : table.getState().pagination.pageSize;
  const effectiveTotalItems = isServerSide
    ? (totalItems ?? data.length)
    : table.getFilteredRowModel().rows.length;

  // --- Page change handlers ---

  const handlePageChange = useCallback(
    (page: number) => {
      if (isServerSide) {
        updateServerParams({ page: String(page) });
      } else {
        table.setPageIndex(page - 1);
        updateClientParams({ page: String(page) });
      }
    },
    [isServerSide, updateServerParams, updateClientParams, table],
  );

  const handlePageSizeChange = useCallback(
    (size: number) => {
      if (isServerSide) {
        updateServerParams({ limit: String(size) }, true);
      } else {
        table.setPageSize(size);
        table.setPageIndex(0);
        updateClientParams({ limit: String(size) }, true);
      }
    },
    [isServerSide, updateServerParams, updateClientParams, table],
  );

  return (
    <div>
      <DataTableToolbar
        searchValue={isServerSide ? urlSearch : clientSearch}
        onSearchChange={handleSearchChange}
        searchPlaceholder={searchPlaceholder}
        enableSearch={enableSearch}
        filterConfig={filterConfig}
        facetedFilterValues={facetedFilterValues}
        onFacetedFilterChange={handleFacetedFilterChange}
        onResetFilters={handleResetFilters}
        hasActiveFilters={hasActiveFilters}
        toolbarActions={toolbarActions}
        searchColumn={searchColumn}
        onSearchColumnChange={handleSearchColumnChange}
      />

      <div className="card overflow-hidden">
        {/* Tables are the one thing allowed to exceed the viewport, so give
            them their own scroll container rather than clipping the columns. */}
        <div className="overflow-x-auto">
        <table className="table-theme" aria-label={ariaLabel}>
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <th
                    key={header.id}
                    scope="col"
                    aria-sort={
                      header.column.getCanSort()
                        ? header.column.getIsSorted() === "asc"
                          ? "ascending"
                          : header.column.getIsSorted() === "desc"
                            ? "descending"
                            : "none"
                        : undefined
                    }
                    style={header.getSize() !== 150 ? { width: header.getSize() } : undefined}
                  >
                    {header.isPlaceholder
                      ? null
                      : flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {isLoading ? (
              Array.from({ length: effectivePageSize }).map((_, rowIdx) => (
                <tr key={`skeleton-${rowIdx}`}>
                  {allColumns.map((_, colIdx) => (
                    <td key={`skeleton-${rowIdx}-${colIdx}`}>
                      <div className="h-4 bg-theme-tertiary rounded animate-pulse" />
                    </td>
                  ))}
                </tr>
              ))
            ) : table.getRowModel().rows.length > 0 ? (
              table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={onRowClick ? "cursor-pointer" : ""}
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
              ))
            ) : (
              <tr>
                <td
                  colSpan={allColumns.length}
                  className="text-center py-12 text-theme-secondary"
                >
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      </div>

      <DataTablePagination
        currentPage={effectiveCurrentPage}
        pageCount={effectivePageCount}
        pageSize={effectivePageSize}
        totalItems={effectiveTotalItems}
        onPageChange={handlePageChange}
        onPageSizeChange={handlePageSizeChange}
      />
    </div>
  );
}
