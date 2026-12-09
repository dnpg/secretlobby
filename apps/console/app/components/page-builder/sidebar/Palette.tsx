import { cn, useColorMode } from "@secretlobby/ui";
import { createSection } from "../state/helpers";
import { PRESETS, PRESET_DRAG_MIME, type Preset } from "../state/presets";
import { usePageBuilder } from "../state/provider";
import type { Selection } from "../state/reducer";
import type { Section } from "../state/types";
import { DragHandleIcon } from "../icons";

// =============================================================================
// Palette
// -----------------------------------------------------------------------------
// The "ready-made sections & blocks" panel — a tab inside LeftRail (see
// LeftRail.tsx's tab strip). Renders every entry in `state/presets.ts` as a
// card the user can either click (reliable insert path) or drag onto the
// canvas (native HTML5 drag/drop — see the PRESET_DRAG_MIME comment in
// presets.ts for why this isn't a dnd-kit drag).
//
// Click-to-insert target resolution:
//   - "section" presets always append a new section to the end of the page.
//   - "block" presets insert into the currently selected column (or the
//     column of the currently selected section/block), falling back to the
//     last column of the last section, and finally to a freshly created
//     section when the page has none yet.
// =============================================================================

function resolveBlockTarget(
  sections: Section[],
  selection: Selection,
): { sectionId: string; columnId: string } | null {
  if (selection.kind === "column") {
    return { sectionId: selection.sectionId, columnId: selection.columnId };
  }
  if (selection.kind === "block") {
    return { sectionId: selection.sectionId, columnId: selection.columnId };
  }
  if (selection.kind === "section") {
    const section = sections.find((s) => s.id === selection.sectionId);
    const column = section?.columns[0];
    if (section && column) {
      return { sectionId: section.id, columnId: column.id };
    }
  }
  const last = sections[sections.length - 1];
  const column = last?.columns[0];
  if (last && column) {
    return { sectionId: last.id, columnId: column.id };
  }
  return null;
}

export function Palette() {
  const { state, dispatch } = usePageBuilder();
  const { resolvedMode } = useColorMode();
  const isDarkMode = resolvedMode === "dark";

  const insertPreset = (preset: Preset) => {
    const ctx = { defaultPlaylistId: state.defaultPlaylistId };
    if (preset.kind === "section") {
      const section = preset.build(ctx);
      dispatch({ type: "addSection", section, select: true });
      return;
    }
    const block = preset.build(ctx);
    let target = resolveBlockTarget(state.sections, state.selection);
    if (!target) {
      // No sections on the page yet — create one to hold the new block.
      const section = createSection(1);
      dispatch({ type: "addSection", section, select: false });
      target = { sectionId: section.id, columnId: section.columns[0].id };
    }
    dispatch({
      type: "addBlock",
      sectionId: target.sectionId,
      columnId: target.columnId,
      block,
      select: true,
    });
  };

  return (
    <div className="flex-1 overflow-y-auto p-2 space-y-2">
      <p className="px-1 pt-1 text-xs text-theme-muted">
        Click to add, or drag onto the page. Blocks land in the selected
        column; sections are added to the end of the page.
      </p>
      <div className="space-y-1.5">
        {PRESETS.map((preset) => (
          <PaletteCard
            key={preset.id}
            preset={preset}
            isDarkMode={isDarkMode}
            onInsert={() => insertPreset(preset)}
          />
        ))}
      </div>
    </div>
  );
}

interface PaletteCardProps {
  preset: Preset;
  isDarkMode: boolean;
  onInsert: () => void;
}

function PaletteCard({ preset, isDarkMode, onInsert }: PaletteCardProps) {
  const Icon = preset.icon;
  return (
    <button
      type="button"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(PRESET_DRAG_MIME, preset.id);
        e.dataTransfer.effectAllowed = "copy";
      }}
      onClick={onInsert}
      aria-label={`Add ${preset.label} — ${preset.description}`}
      title={`Add ${preset.label} (click to insert, or drag onto the page)`}
      className={cn(
        "group w-full flex items-start gap-2 px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer",
        isDarkMode
          ? "border-white/10 hover:border-white/30 hover:bg-white/5"
          : "border-black/10 hover:border-black/30 hover:bg-black/5",
      )}
    >
      <DragHandleIcon
        className={cn(
          "flex-shrink-0 mt-1.5 w-3 h-3 opacity-40 group-hover:opacity-80 transition-opacity",
          isDarkMode ? "text-white" : "text-black",
        )}
      />
      <span
        className={cn(
          "flex-shrink-0 mt-0.5 w-8 h-8 rounded-md flex items-center justify-center",
          isDarkMode ? "bg-white/10 text-white" : "bg-black/5 text-black",
        )}
      >
        <Icon className="w-4 h-4" />
      </span>
      <span className="flex-1 min-w-0">
        <span className="flex items-center gap-1.5">
          <span
            className={cn(
              "text-sm font-medium truncate",
              isDarkMode ? "text-white" : "text-black",
            )}
          >
            {preset.label}
          </span>
          <span
            className={cn(
              "text-[10px] uppercase tracking-wide px-1 py-px rounded flex-shrink-0",
              isDarkMode
                ? "bg-white/10 text-white/60"
                : "bg-black/5 text-black/50",
            )}
          >
            {preset.kind}
          </span>
        </span>
        <span className="block text-xs text-theme-muted mt-0.5">
          {preset.description}
        </span>
      </span>
    </button>
  );
}
