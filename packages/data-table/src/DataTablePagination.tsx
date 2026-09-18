interface DataTablePaginationProps {
  currentPage: number;
  pageCount: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

function getVisiblePages(currentPage: number, pageCount: number): (number | "ellipsis")[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, i) => i + 1);
  }

  const pages: (number | "ellipsis")[] = [1];

  if (currentPage > 3) {
    pages.push("ellipsis");
  }

  const start = Math.max(2, currentPage - 1);
  const end = Math.min(pageCount - 1, currentPage + 1);

  for (let i = start; i <= end; i++) {
    pages.push(i);
  }

  if (currentPage < pageCount - 2) {
    pages.push("ellipsis");
  }

  if (pageCount > 1) {
    pages.push(pageCount);
  }

  return pages;
}

export function DataTablePagination({
  currentPage,
  pageCount,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
}: DataTablePaginationProps) {
  if (totalItems === 0) return null;

  const startRow = (currentPage - 1) * pageSize + 1;
  const endRow = Math.min(currentPage * pageSize, totalItems);
  const visiblePages = getVisiblePages(currentPage, pageCount);

  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mt-4 text-sm">
      <div className="flex items-center gap-3 text-theme-secondary">
        <span>
          Showing {startRow}–{endRow} of {totalItems}
        </span>
        <select
          value={pageSize}
          onChange={(e) => onPageSizeChange(Number(e.target.value))}
          className="input-theme px-2 py-1 text-sm rounded-lg cursor-pointer"
        >
          {[10, 25, 50].map((size) => (
            <option key={size} value={size}>
              {size} / page
            </option>
          ))}
        </select>
      </div>

      {pageCount > 1 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onPageChange(currentPage - 1)}
            disabled={currentPage <= 1}
            aria-label="Previous page"
            className="px-2.5 py-1.5 rounded-lg bg-theme-tertiary hover:bg-theme-secondary disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M15 18l-6-6 6-6" />
            </svg>
          </button>

          {visiblePages.map((page, idx) =>
            page === "ellipsis" ? (
              <span key={`ellipsis-${idx}`} className="px-2 py-1.5 text-theme-muted">
                &hellip;
              </span>
            ) : (
              <button
                key={page}
                type="button"
                onClick={() => onPageChange(page)}
                aria-label={`Page ${page}`}
                aria-current={page === currentPage ? "page" : undefined}
                className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                  page === currentPage
                    ? "bg-(--color-brand-red-muted) text-(--color-brand-red) font-medium"
                    : "hover:bg-theme-tertiary text-theme-secondary"
                }`}
              >
                {page}
              </button>
            ),
          )}

          <button
            type="button"
            onClick={() => onPageChange(currentPage + 1)}
            disabled={currentPage >= pageCount}
            aria-label="Next page"
            className="px-2.5 py-1.5 rounded-lg bg-theme-tertiary hover:bg-theme-secondary disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
          >
            <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M9 18l6-6-6-6" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
