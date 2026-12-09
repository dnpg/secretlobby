import { DataTableFacetedFilter } from "./DataTableFacetedFilter";

export interface FacetedFilterOption {
  label: string;
  value: string;
}

export interface FacetedFilterConfig {
  columnId: string;
  title: string;
  options: FacetedFilterOption[];
  urlParam?: string;
}

export interface SearchColumnOption {
  value: string;
  label: string;
}

export interface FilterConfig {
  facetedFilters?: FacetedFilterConfig[];
  searchColumns?: SearchColumnOption[];
}

interface DataTableToolbarProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder?: string;
  enableSearch?: boolean;
  filterConfig?: FilterConfig;
  facetedFilterValues: Record<string, Set<string>>;
  onFacetedFilterChange: (columnId: string, values: Set<string>) => void;
  onResetFilters: () => void;
  hasActiveFilters: boolean;
  toolbarActions?: React.ReactNode;
  searchColumn?: string;
  onSearchColumnChange?: (column: string) => void;
}

export function DataTableToolbar({
  searchValue,
  onSearchChange,
  searchPlaceholder = "Search…",
  enableSearch = true,
  filterConfig,
  facetedFilterValues,
  onFacetedFilterChange,
  onResetFilters,
  hasActiveFilters,
  toolbarActions,
  searchColumn,
  onSearchColumnChange,
}: DataTableToolbarProps) {
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 mb-4">
      {enableSearch && (
        <div className="flex items-center gap-2 w-full sm:w-auto">
          {filterConfig?.searchColumns && filterConfig.searchColumns.length > 1 && (
            <select
              value={searchColumn ?? ""}
              onChange={(e) => onSearchColumnChange?.(e.target.value)}
              className="input-theme px-2 py-1.5 text-sm rounded-lg cursor-pointer"
            >
              <option value="">All fields</option>
              {filterConfig.searchColumns.map((col) => (
                <option key={col.value} value={col.value}>
                  {col.label}
                </option>
              ))}
            </select>
          )}
          <input
            type="text"
            value={searchValue}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={searchPlaceholder}
            className="input-theme px-3 py-1.5 text-sm rounded-lg w-full sm:w-80"
          />
        </div>
      )}

      {filterConfig?.facetedFilters && filterConfig.facetedFilters.length > 0 && (
        <div className="flex items-center gap-1.5">
          {filterConfig.facetedFilters.map((filter) => (
            <DataTableFacetedFilter
              key={filter.columnId}
              title={filter.title}
              options={filter.options}
              selectedValues={facetedFilterValues[filter.columnId] ?? new Set()}
              onSelectionChange={(values) => onFacetedFilterChange(filter.columnId, values)}
            />
          ))}
        </div>
      )}

      {hasActiveFilters && (
        <button
          type="button"
          onClick={onResetFilters}
          className="px-3 py-1.5 text-sm text-theme-muted hover:text-theme-primary transition cursor-pointer"
        >
          Reset
        </button>
      )}

      {toolbarActions && (
        <div className="ml-auto flex items-center gap-2">
          {toolbarActions}
        </div>
      )}
    </div>
  );
}
