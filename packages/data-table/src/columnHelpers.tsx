import type { Column, ColumnDef, CellContext } from "@tanstack/react-table";

function SortIcon<TData>({ column }: { column: Column<TData> }) {
  const sorted = column.getIsSorted();
  if (sorted === "asc") {
    return (
      <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 4l4 5H4l4-5z" />
      </svg>
    );
  }
  if (sorted === "desc") {
    return (
      <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="currentColor">
        <path d="M8 12l-4-5h8l-4 5z" />
      </svg>
    );
  }
  return (
    <svg className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition-opacity text-theme-muted" viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 3l4 5H4l4-5zM8 13l-4-5h8l-4 5z" />
    </svg>
  );
}

export function createSortableHeader<TData>(label: string) {
  return function SortableHeader({ column }: { column: Column<TData> }) {
    return (
      <button
        type="button"
        onClick={column.getToggleSortingHandler()}
        className="flex items-center gap-1 group cursor-pointer select-none"
      >
        {label}
        <SortIcon column={column} />
      </button>
    );
  };
}

export function createTextColumn<TData>(
  accessorKey: string,
  label: string,
  options?: {
    sortable?: boolean;
    truncate?: boolean;
    className?: string;
    cell?: (value: string, row: TData) => React.ReactNode;
  },
): ColumnDef<TData, string> {
  return {
    accessorKey,
    header: options?.sortable !== false
      ? ({ column }) => {
          const Header = createSortableHeader<TData>(label);
          return <Header column={column} />;
        }
      : label,
    cell: (info: CellContext<TData, string>) => {
      if (options?.cell) return options.cell(info.getValue(), info.row.original);
      const value = info.getValue();
      const cls = options?.className ?? "text-theme-primary";
      return (
        <span className={`${cls} ${options?.truncate ? "block max-w-[200px] truncate" : ""}`}>
          {value ?? "—"}
        </span>
      );
    },
  };
}

export function createDateColumn<TData>(
  accessorKey: string,
  label: string,
  options?: {
    sortable?: boolean;
    format?: (date: Date) => string;
  },
): ColumnDef<TData, string> {
  const fmt = options?.format ?? ((d: Date) => d.toISOString().slice(0, 10));
  return {
    accessorKey,
    header: options?.sortable !== false
      ? ({ column }) => {
          const Header = createSortableHeader<TData>(label);
          return <Header column={column} />;
        }
      : label,
    cell: ({ getValue }: CellContext<TData, string>) => {
      const value = getValue();
      if (!value) return <span className="text-theme-muted">—</span>;
      return (
        <span className="text-theme-secondary text-sm">
          {fmt(new Date(value))}
        </span>
      );
    },
  };
}

export function createBadgeColumn<TData>(
  accessorKey: string,
  label: string,
  options?: {
    sortable?: boolean;
    colorMap?: Record<string, string>;
    variants?: Record<string, { label: string; className: string }>;
  },
): ColumnDef<TData, string> {
  const defaultColorMap: Record<string, string> = {
    active: "bg-green-500/20 text-green-400",
    published: "bg-green-500/20 text-green-400",
    enabled: "bg-green-500/20 text-green-400",
    inactive: "bg-yellow-500/20 text-yellow-400",
    draft: "bg-yellow-500/20 text-yellow-400",
    disabled: "bg-yellow-500/20 text-yellow-400",
    error: "bg-red-500/20 text-red-400",
    deleted: "bg-red-500/20 text-red-400",
  };
  const colorMap = { ...defaultColorMap, ...options?.colorMap };

  return {
    accessorKey,
    header: options?.sortable !== false
      ? ({ column }) => {
          const Header = createSortableHeader<TData>(label);
          return <Header column={column} />;
        }
      : label,
    cell: ({ getValue }: CellContext<TData, string>) => {
      const value = String(getValue() ?? "—");

      if (options?.variants) {
        const variant = options.variants[value] ?? {
          label: value,
          className: "bg-theme-tertiary text-theme-secondary",
        };
        return (
          <span className={`px-2 py-1 text-xs rounded-full ${variant.className}`}>
            {variant.label}
          </span>
        );
      }

      const colorClass = colorMap[value.toLowerCase()] ?? "bg-theme-tertiary text-theme-secondary";
      return (
        <span className={`px-2 py-1 text-xs rounded-full ${colorClass}`}>
          {value}
        </span>
      );
    },
  };
}
