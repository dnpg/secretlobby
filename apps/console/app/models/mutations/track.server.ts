import { prisma } from "@secretlobby/db";

export type TrackMutationResult =
  | { ok: true }
  | { ok: false; error: "not_found" };

export async function createTrack(data: {
  lobbyId: string;
  // Phase 6: prefer attaching new tracks to a playlist. Optional for legacy
  // call sites that haven't migrated yet — those tracks will inherit the
  // lobby's default playlist via a future tightening migration.
  playlistId?: string;
  title: string;
  artist?: string | null;
  filename: string;
  mediaId?: string;
  position: number;
}) {
  return prisma.track.create({
    data: {
      lobbyId: data.lobbyId,
      playlistId: data.playlistId,
      title: data.title,
      artist: data.artist,
      filename: data.filename,
      mediaId: data.mediaId,
      position: data.position,
    },
  });
}

export async function updateTrack(
  id: string,
  lobbyId: string,
  data: {
    title?: string;
    artist?: string | null;
    filename?: string;
    mediaId?: string;
    // `null` clears the cover; `undefined` leaves it untouched.
    coverMediaId?: string | null;
    position?: number;
  }
): Promise<TrackMutationResult> {
  const { count } = await prisma.track.updateMany({
    where: { id, lobbyId },
    data,
  });
  if (count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}

export async function deleteTrack(id: string, lobbyId: string): Promise<TrackMutationResult> {
  const { count } = await prisma.track.deleteMany({
    where: { id, lobbyId },
  });
  if (count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}

export async function reorderTracks(order: string[], lobbyId: string): Promise<TrackMutationResult> {
  const results = await prisma.$transaction(
    order.map((id, idx) =>
      prisma.track.updateMany({ where: { id, lobbyId }, data: { position: idx } })
    )
  );
  const notFound = results.some((r) => r.count === 0);
  if (notFound) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}

export async function swapTrackPositions(
  trackAId: string,
  trackANewPosition: number,
  trackBId: string,
  trackBNewPosition: number,
  lobbyId: string
): Promise<TrackMutationResult> {
  const [a, b] = await prisma.$transaction([
    prisma.track.updateMany({ where: { id: trackAId, lobbyId }, data: { position: trackANewPosition } }),
    prisma.track.updateMany({ where: { id: trackBId, lobbyId }, data: { position: trackBNewPosition } }),
  ]);
  if (a.count === 0 || b.count === 0) {
    return { ok: false, error: "not_found" };
  }
  return { ok: true };
}
