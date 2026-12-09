// Cross-surface preset drag: palette (LeftRail) → canvas.
// =============================================================================
// The palette and the canvas each run their own dnd-kit DndContext tree and
// dnd-kit cannot drag between them, so presets are dragged with the browser's
// native HTML5 drag events instead.
//
// The first version of this put `onDragOver`/`onDrop` on each column. That
// mostly did not work: a column that already has blocks is almost entirely
// covered by its children, and `dragover` fires on the deepest element under
// the pointer. Unless the user happened to hit the thin strip of bare column
// around the blocks, nothing responded — which read as "the palette is
// broken".
//
// So the whole interaction is handled ONCE at the canvas root, which is always
// an ancestor of the pointer:
//
//   * Every drop zone registers its DOM node here while it is mounted.
//   * On `dragover` the root measures the registered rects against the pointer
//     and picks the nearest one, so the highlight follows the mouse and there
//     is always exactly one active target.
//   * On `drop` the root inserts into whatever was nearest.
//
// Zones never handle their own events; they only read `activeZoneId` to draw
// themselves. That keeps "which zone is active" in one place instead of racing
// between sibling dragenter/dragleave handlers.

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

/** Where a preset can land. */
export type PresetDropZone =
  | { id: string; kind: "column"; sectionId: string; columnId: string }
  | { id: string; kind: "end-of-page" };

interface PresetDropContextValue {
  /** True while a preset from the palette is being dragged over the page. */
  isDragging: boolean;
  /** The zone currently nearest the pointer, or null. */
  activeZoneId: string | null;
  registerZone: (zone: PresetDropZone, node: HTMLElement | null) => void;
}

const PresetDropContext = createContext<PresetDropContextValue | null>(null);

/** Read the drag state. Safe outside a provider (returns an inert value). */
export function usePresetDrop(): PresetDropContextValue {
  return (
    useContext(PresetDropContext) ?? {
      isDragging: false,
      activeZoneId: null,
      registerZone: () => {},
    }
  );
}

/**
 * Register a node as a drop zone and learn whether it is the active one.
 * Call the returned `ref` on the element that should light up.
 */
export function useDropZone(zone: PresetDropZone) {
  const { registerZone, activeZoneId, isDragging } = usePresetDrop();
  const ref = useCallback(
    (node: HTMLElement | null) => registerZone(zone, node),
    // `zone` is a fresh object each render; its fields are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [registerZone, zone.id, zone.kind],
  );
  return { ref, isActive: activeZoneId === zone.id, isDragging };
}

/** Squared distance from a point to a rect (0 when inside it). */
function distanceToRect(x: number, y: number, r: DOMRect): number {
  const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
  const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
  return dx * dx + dy * dy;
}

export interface PresetDropProviderProps {
  children: ReactNode;
  /** Insert the dragged preset into the resolved zone. */
  onDropPreset: (presetId: string, zone: PresetDropZone) => void;
  /** The MIME type the palette writes on dragstart. */
  mime: string;
  /** Rendered as the canvas root element's className. */
  className?: string;
  enabled?: boolean;
}

export function PresetDropProvider({
  children,
  onDropPreset,
  mime,
  className,
  enabled = true,
}: PresetDropProviderProps) {
  const zones = useRef(new Map<string, { zone: PresetDropZone; node: HTMLElement }>());
  const [isDragging, setIsDragging] = useState(false);
  const [activeZoneId, setActiveZoneId] = useState<string | null>(null);

  const registerZone = useCallback(
    (zone: PresetDropZone, node: HTMLElement | null) => {
      if (node) zones.current.set(zone.id, { zone, node });
      else zones.current.delete(zone.id);
    },
    [],
  );

  // Nearest zone to the pointer. Zones the pointer is inside score 0, so a
  // column under the cursor always wins over a far-away one; when the pointer
  // is between zones the closest edge wins, which is what makes the highlight
  // track the mouse instead of sticking to whatever it entered first.
  const resolveZone = useCallback((x: number, y: number): PresetDropZone | null => {
    let best: PresetDropZone | null = null;
    let bestDistance = Infinity;
    for (const { zone, node } of zones.current.values()) {
      if (!node.isConnected) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const d = distanceToRect(x, y, rect);
      if (d < bestDistance) {
        bestDistance = d;
        best = zone;
      }
    }
    return best;
  }, []);

  const carriesPreset = useCallback(
    (e: React.DragEvent) => e.dataTransfer.types.includes(mime),
    [mime],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!enabled || !carriesPreset(e)) return;
      // Without preventDefault the browser refuses the drop outright.
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      setIsDragging(true);
      const zone = resolveZone(e.clientX, e.clientY);
      setActiveZoneId(zone?.id ?? null);
    },
    [enabled, carriesPreset, resolveZone],
  );

  const reset = useCallback(() => {
    setIsDragging(false);
    setActiveZoneId(null);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    // dragleave also fires when crossing into a child, so only clear when the
    // pointer has actually left the canvas root.
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    reset();
  }, [reset]);

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!enabled || !carriesPreset(e)) return;
      e.preventDefault();
      const presetId = e.dataTransfer.getData(mime);
      const zone = resolveZone(e.clientX, e.clientY);
      reset();
      if (presetId && zone) onDropPreset(presetId, zone);
    },
    [enabled, carriesPreset, mime, resolveZone, reset, onDropPreset],
  );

  const value = useMemo(
    () => ({ isDragging, activeZoneId, registerZone }),
    [isDragging, activeZoneId, registerZone],
  );

  return (
    <PresetDropContext.Provider value={value}>
      <div
        className={className}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onDragEnd={reset}
      >
        {children}
      </div>
    </PresetDropContext.Provider>
  );
}
