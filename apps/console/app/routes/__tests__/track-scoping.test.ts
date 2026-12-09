// Regression test for the in-flight lobby-scoping change to
// `apps/console/app/models/mutations/track.server.ts` (being made by
// another agent in parallel). The contract: `updateTrack(id, lobbyId, data)`
// and `deleteTrack(id, lobbyId)` must scope their Prisma call by `lobbyId`
// (using `updateMany`/`deleteMany`, since a plain `update`/`delete` by `id`
// alone can't express "and it must belong to this lobby") and must report a
// not-found outcome — `{ ok: false, error: "not_found" }`, or a `count: 0`
// result — when the track belongs to a different lobby, instead of
// mutating (or throwing a Prisma "record not found") across lobby
// boundaries.
//
// The current implementation still takes `updateTrack(id, data)` /
// `deleteTrack(id)` (two args, no lobby scoping) and calls
// `prisma.track.update`/`.delete`, so this test is expected to fail in this
// worktree until that change lands — see the report.
import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = {
  track: {
    updateMany: vi.fn(async () => ({ count: 0 })),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  },
};
vi.mock("@secretlobby/db", () => ({ prisma: prismaMock }));

/** Accepts either documented not-found shape: `{ ok: false, error:
 * "not_found" }` or a Prisma-style `{ count: 0 }`. */
function expectNotFound(result: unknown) {
  if (result && typeof result === "object" && "count" in (result as Record<string, unknown>)) {
    expect((result as { count: number }).count).toBe(0);
    return;
  }
  expect(result).toMatchObject({ ok: false, error: "not_found" });
}

beforeEach(() => {
  vi.clearAllMocks();
});

// The prisma mocks are untyped vi.fn()s, so `mock.calls` is inferred as `[]`
// and indexing it is a type error. Read the first argument through an
// unknown[] view instead.
function firstArg(fn: { mock: { calls: unknown[][] } }): {
  where?: Record<string, unknown>;
} {
  const args = fn.mock.calls[0] ?? [];
  return (args[0] ?? {}) as { where?: Record<string, unknown> };
}

describe("track mutations are scoped by lobbyId", () => {
  it("updateTrack scopes the update by lobbyId and reports not-found for a track in another lobby", async () => {
    const { updateTrack } = await import("../../models/mutations/track.server");

    // Cast to `any`: exercises the post-merge 3-arg contract
    // (id, lobbyId, data). Today's implementation only takes (id, data), so
    // this call intentionally doesn't match the current type signature.
    const result = await (updateTrack as (...args: unknown[]) => Promise<unknown>)(
      "track-1",
      "lobby-a",
      { title: "New title" },
    );

    expect(prismaMock.track.updateMany).toHaveBeenCalledTimes(1);
    const call = firstArg(prismaMock.track.updateMany);
    expect(call.where).toMatchObject({ id: "track-1", lobbyId: "lobby-a" });

    expectNotFound(result);
  });

  it("deleteTrack scopes the delete by lobbyId and reports not-found for a track in another lobby", async () => {
    const { deleteTrack } = await import("../../models/mutations/track.server");

    // Cast to `any`: exercises the post-merge 2-arg contract (id, lobbyId).
    // Today's implementation only takes (id).
    const result = await (deleteTrack as (...args: unknown[]) => Promise<unknown>)(
      "track-1",
      "lobby-a",
    );

    expect(prismaMock.track.deleteMany).toHaveBeenCalledTimes(1);
    const call = firstArg(prismaMock.track.deleteMany);
    expect(call.where).toMatchObject({ id: "track-1", lobbyId: "lobby-a" });

    expectNotFound(result);
  });
});
