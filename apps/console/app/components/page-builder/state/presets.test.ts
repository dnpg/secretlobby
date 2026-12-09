import { describe, it, expect } from "vitest";
import { PRESETS, getPresetById } from "~/components/page-builder/state/presets";

describe("page-builder presets", () => {
  it("every preset builds something valid", () => {
    for (const p of PRESETS) {
      const built: any = p.build({ defaultPlaylistId: "pl-1" });
      expect(built, `${p.id} built nothing`).toBeTruthy();
      expect(built.id, `${p.id} has no id`).toBeTruthy();
      if (p.kind === "section") {
        expect(Array.isArray(built.columns), `${p.id} has no columns`).toBe(true);
        expect(built.columns.length, `${p.id} has zero columns`).toBeGreaterThan(0);
        const total = built.columns.reduce((n: number, c: any) => n + c.blocks.length, 0);
        expect(total, `${p.id} section has no blocks`).toBeGreaterThan(0);
        for (const c of built.columns) {
          for (const b of c.blocks) {
            expect(b.type, `${p.id} block missing type`).toBeTruthy();
            expect(b.content, `${p.id} block missing content`).toBeDefined();
          }
        }
      } else {
        expect(built.type, `${p.id} block missing type`).toBeTruthy();
        expect(built.content, `${p.id} block missing content`).toBeDefined();
      }
    }
  });

  it("ids are unique and resolvable", () => {
    const ids = PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(getPresetById(id)?.id).toBe(id);
  });

  it("the player preset is wired to the playlist", () => {
    const player: any = getPresetById("player")!.build({ defaultPlaylistId: "pl-42" });
    expect(player.content.playlistId).toBe("pl-42");
  });
});
