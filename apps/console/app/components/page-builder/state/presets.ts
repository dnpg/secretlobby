import type { FC } from "react";
import type {
  Block,
  CardBlockContent,
  PlayerBlockContent,
  Section,
} from "./types";
import {
  createBlock,
  createEmptyParagraphBlock,
  createHeadingBlock,
  createParagraphBlock,
  createSection,
} from "./helpers";
import {
  CardIcon,
  GalleryIcon,
  HeadingIcon,
  ImageIcon,
  LayoutIcon,
  PlayerIcon,
  SocialLinksIcon,
} from "../icons";

// =============================================================================
// Section / block presets
// -----------------------------------------------------------------------------
// A registry of ready-made, pre-filled sections and blocks the user can drag
// or click into the page instead of starting from an empty "Add block" list.
// Every preset is built from the same factories `createDefaultPageLayout`
// uses (`createBlock`, `createSection`, `createHeadingBlock`,
// `createParagraphBlock`) so a preset looks exactly like something the user
// could have built by hand — same ids, same shapes, nothing bespoke.
//
// `kind` drives where a preset can land:
//   "block"   — a single Block, inserted into an existing column.
//   "section" — a full Section (one or more columns), appended to the page.
// =============================================================================

export interface PresetContext {
  /** The lobby's default playlist id — wired into any Player block a preset
   *  creates so it renders something real on first paint. */
  defaultPlaylistId: string;
}

interface PresetBase {
  id: string;
  label: string;
  description: string;
  icon: FC<{ className?: string }>;
}

export interface BlockPreset extends PresetBase {
  kind: "block";
  build: (ctx: PresetContext) => Block;
}

export interface SectionPreset extends PresetBase {
  kind: "section";
  build: (ctx: PresetContext) => Section;
}

export type Preset = BlockPreset | SectionPreset;

// The mime type used to hand a preset id across the native HTML5 drag/drop
// boundary. Deliberately NOT a dnd-kit drag — the palette lives in the left
// rail and the canvas runs its own, separate dnd-kit `DndContext` (see
// Canvas.tsx); dnd-kit doesn't support dragging between two independent
// `DndContext` trees without a substantial restructure. Native HTML5
// draggable/dragover/drop events are a different browser mechanism that
// dnd-kit's pointer sensors don't listen for, so the two coexist cleanly and
// this still gives a real cross-panel drag.
export const PRESET_DRAG_MIME = "application/x-secretlobby-preset";

export const PRESETS: Preset[] = [
  {
    id: "player",
    kind: "block",
    label: "Player",
    description: "Audio player wired to your default playlist",
    icon: PlayerIcon,
    build: (ctx) => {
      const block = createBlock("player");
      (block.content as PlayerBlockContent).playlistId = ctx.defaultPlaylistId;
      return block;
    },
  },
  {
    id: "card",
    kind: "block",
    label: "Card",
    description: "Text card with a heading and a paragraph",
    icon: CardIcon,
    // getDefaultBlockContent("card") already seeds a heading + paragraph —
    // createBlock("card") reuses it as-is.
    build: () => createBlock("card"),
  },
  {
    id: "social-links",
    kind: "block",
    label: "Social links",
    description: "Icon row linking out to your profiles",
    icon: SocialLinksIcon,
    build: () => createBlock("socialLinks"),
  },
  {
    id: "gallery",
    kind: "block",
    label: "Gallery",
    description: "Photo gallery block",
    icon: GalleryIcon,
    build: () => createBlock("gallery"),
  },
  {
    id: "text",
    kind: "section",
    label: "Text",
    description: "A section with a heading and a paragraph",
    icon: HeadingIcon,
    build: () => {
      const section = createSection(1);
      section.name = "Text";
      section.columns[0].name = "Container";
      section.columns[0].blocks = [
        createHeadingBlock("A few words"),
        createParagraphBlock(
          "Say what this release is about, or leave a note for whoever's listening.",
        ),
        createEmptyParagraphBlock(),
      ];
      return section;
    },
  },
  {
    id: "about",
    kind: "section",
    label: "About section",
    description: "A card introducing the band, ready to edit",
    icon: CardIcon,
    build: () => {
      const section = createSection(1);
      section.name = "About";
      section.columns[0].name = "Container";
      const card = createBlock("card");
      (card.content as CardBlockContent).blocks = [
        createHeadingBlock("About us"),
        createParagraphBlock(
          "We're a band sharing new music with you before it's out anywhere else. A couple of sentences here is plenty — where you're from, what you sound like, what this release is about.",
        ),
      ];
      section.columns[0].blocks = [card, createEmptyParagraphBlock()];
      return section;
    },
  },
  {
    id: "player-notes",
    kind: "section",
    label: "Player + notes",
    description: "Player on the left, track notes on the right",
    icon: LayoutIcon,
    build: (ctx) => {
      const section = createSection(2);
      section.name = "Player + notes";
      section.columns[0].name = "Player";
      const player = createBlock("player");
      (player.content as PlayerBlockContent).playlistId = ctx.defaultPlaylistId;
      section.columns[0].blocks = [player, createEmptyParagraphBlock()];

      section.columns[1].name = "Notes";
      const notes = createBlock("card");
      (notes.content as CardBlockContent).blocks = [
        createHeadingBlock("Track notes"),
        createParagraphBlock(
          "Add a line about each song — when it was recorded, who played on it, or why it matters to you.",
        ),
      ];
      section.columns[1].blocks = [notes, createEmptyParagraphBlock()];
      return section;
    },
  },
  {
    id: "hero",
    kind: "section",
    label: "Hero",
    description: "Image up top with a heading and a paragraph",
    icon: ImageIcon,
    build: () => {
      const section = createSection(1);
      section.name = "Hero";
      section.columns[0].name = "Container";
      section.columns[0].blocks = [
        createBlock("image"),
        createHeadingBlock("New music is here", 1),
        createParagraphBlock(
          "Straight from the studio to you. Have a listen and let us know what you think.",
        ),
        createEmptyParagraphBlock(),
      ];
      return section;
    },
  },
];

export function getPresetById(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id);
}
