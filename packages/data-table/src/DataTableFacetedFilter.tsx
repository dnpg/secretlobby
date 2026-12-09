import { useState, useRef, useEffect } from "react";
import type { FacetedFilterOption } from "./DataTableToolbar";

interface DataTableFacetedFilterProps {
  title: string;
  options: FacetedFilterOption[];
  selectedValues: Set<string>;
  onSelectionChange: (values: Set<string>) => void;
}

export function DataTableFacetedFilter({
  title,
  options,
  selectedValues,
  onSelectionChange,
}: DataTableFacetedFilterProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    if (open) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [open]);

  function toggleValue(value: string) {
    const next = new Set(selectedValues);
    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }
    onSelectionChange(next);
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg border border-theme transition cursor-pointer ${
          selectedValues.size > 0
            ? "bg-(--color-brand-red-muted) text-(--color-brand-red) border-(--color-brand-red)/30"
            : "text-theme-secondary hover:text-theme-primary hover:bg-theme-tertiary"
        }`}
      >
        {title}
        {selectedValues.size > 0 && (
          <span className="flex items-center justify-center w-5 h-5 text-xs rounded-full bg-(--color-brand-red) text-white">
            {selectedValues.size}
          </span>
        )}
        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div className="absolute z-50 mt-1 min-w-[180px] bg-theme-secondary border border-theme rounded-lg shadow-lg py-1">
          {options.map((option) => (
            <label
              key={option.value}
              className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-theme-tertiary cursor-pointer transition"
            >
              <input
                type="checkbox"
                checked={selectedValues.has(option.value)}
                onChange={() => toggleValue(option.value)}
                className="rounded border-theme accent-(--color-brand-red) cursor-pointer"
              />
              <span className="text-theme-primary">{option.label}</span>
            </label>
          ))}

          {selectedValues.size > 0 && (
            <>
              <div className="border-t border-theme my-1" />
              <button
                type="button"
                onClick={() => onSelectionChange(new Set())}
                className="w-full px-3 py-2 text-sm text-theme-muted hover:text-theme-primary text-left transition cursor-pointer"
              >
                Clear
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
