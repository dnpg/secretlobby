import { useFetcher, redirect } from "react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { prisma } from "@secretlobby/db";
// Type-only: importing Prisma as a value pulls the client into the browser bundle.
import type { Prisma } from "@secretlobby/db";
import { getSession, requireUserAuth, isAdmin } from "@secretlobby/auth";
import type { Route } from "./+types/_layout.maintenance";

export function meta() {
  return [{ title: "Maintenance - Super Admin" }];
}

// Bulk jobs run inside a request, so each click processes at most one batch and
// reports what is left. Click again until the remaining count reaches zero.
// Passwords are pure CPU; HLS downloads, transcodes and re-uploads each track,
// so its batch is deliberately tiny to stay well inside the request timeout.
const PASSWORD_BATCH = 200;
const HLS_BATCH = 3;

const ENC_PREFIX = "enc:v1:";

// React Router does not run the parent `_layout` loader for a child route's
// action request, so this route authorizes every request itself.
async function requireAdminSession(request: Request) {
  const { session } = await getSession(request);

  try {
    requireUserAuth(session, "/login");
  } catch {
    throw redirect("/login");
  }

  if (!isAdmin(session)) {
    throw redirect("/login");
  }

  return session;
}

async function readPasswordStatus() {
  const { getActiveKeyId } = await import("@secretlobby/auth/lobby-password");

  let activeKeyId: string | null = null;
  let keyError: string | null = null;
  try {
    activeKeyId = getActiveKeyId();
  } catch (err) {
    keyError = err instanceof Error ? err.message : "Encryption key not configured";
  }

  const hasPassword = {
    password: { not: null },
    NOT: { password: "" },
  } as const;

  const [total, plaintext, current] = await Promise.all([
    prisma.lobby.count({ where: hasPassword }),
    prisma.lobby.count({
      where: { ...hasPassword, NOT: [{ password: "" }, { password: { startsWith: ENC_PREFIX } }] },
    }),
    activeKeyId
      ? prisma.lobby.count({
          where: { password: { startsWith: `${ENC_PREFIX}${activeKeyId}:` } },
        })
      : Promise.resolve(0),
  ]);

  return {
    activeKeyId,
    keyError,
    total,
    plaintext,
    current,
    // Encrypted, but under a key that is no longer active — step 3 of the
    // rotation runbook in packages/auth/src/lobby-password.server.ts.
    staleKey: Math.max(total - plaintext - current, 0),
  };
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdminSession(request);

  const [passwords, tracksTotal, tracksPending] = await Promise.all([
    readPasswordStatus(),
    prisma.track.count(),
    prisma.track.count({ where: { hlsReady: false } }),
  ]);

  return {
    passwords,
    hls: { total: tracksTotal, pending: tracksPending },
    batchSizes: { passwords: PASSWORD_BATCH, hls: HLS_BATCH },
  };
}

async function recordRun(
  userId: string | null,
  action: string,
  newData: Record<string, unknown>,
) {
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        entityType: "Maintenance",
        newData: newData as Prisma.InputJsonValue,
      },
    });
  } catch {
    // An audit write must never fail the job it is describing.
  }
}

export async function action({ request }: Route.ActionArgs) {
  const session = await requireAdminSession(request);
  const userId = session.userId ?? null;

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "encrypt-passwords") {
    const {
      decryptLobbyPassword,
      encryptLobbyPassword,
      getActiveKeyId,
      isEncryptedLobbyPassword,
    } = await import("@secretlobby/auth/lobby-password");

    let activeKeyId: string;
    try {
      activeKeyId = getActiveKeyId();
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Encryption key not configured",
      };
    }

    // Everything that is not already under the active key, oldest first so
    // repeated runs make steady forward progress.
    const lobbies = await prisma.lobby.findMany({
      where: {
        password: { not: null },
        NOT: [
          { password: "" },
          { password: { startsWith: `${ENC_PREFIX}${activeKeyId}:` } },
        ],
      },
      select: { id: true, password: true },
      orderBy: { createdAt: "asc" },
      take: PASSWORD_BATCH,
    });

    let encrypted = 0;
    let rotated = 0;
    const failures: string[] = [];

    for (const lobby of lobbies) {
      const current = lobby.password ?? "";
      if (!current) continue;

      const wasEncrypted = isEncryptedLobbyPassword(current);
      try {
        const next = encryptLobbyPassword(decryptLobbyPassword(current));
        await prisma.lobby.update({
          where: { id: lobby.id },
          data: { password: next },
        });
        if (wasEncrypted) rotated++;
        else encrypted++;
      } catch (err) {
        // Most likely the key this row was encrypted under is no longer in
        // env. Naming the lobby lets an operator restore that key var.
        failures.push(
          `${lobby.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const remaining = await prisma.lobby.count({
      where: {
        password: { not: null },
        NOT: [
          { password: "" },
          { password: { startsWith: `${ENC_PREFIX}${activeKeyId}:` } },
        ],
      },
    });

    await recordRun(userId, "maintenance.encrypt_lobby_passwords", {
      activeKeyId,
      encrypted,
      rotated,
      failed: failures.length,
      remaining,
    });

    const parts = [`${encrypted} encrypted`, `${rotated} rotated`];
    if (failures.length > 0) parts.push(`${failures.length} failed`);

    return {
      ok: failures.length === 0,
      message: `${parts.join(", ")}. ${remaining} left.`,
      details: failures.slice(0, 5),
    };
  }

  if (intent === "backfill-hls") {
    const { getFile, generateHls, getMediaFolder } = await import(
      "@secretlobby/storage"
    );

    const tracks = await prisma.track.findMany({
      where: { hlsReady: false },
      select: {
        id: true,
        title: true,
        filename: true,
        duration: true,
        media: { select: { key: true } },
      },
      orderBy: { id: "asc" },
      take: HLS_BATCH,
    });

    let converted = 0;
    const failures: string[] = [];

    for (const track of tracks) {
      const mediaKey = track.media?.key ?? track.filename;
      try {
        const file = await getFile(mediaKey);
        if (!file) {
          failures.push(`${track.title}: file not found`);
          continue;
        }

        const result = await generateHls(
          Buffer.from(file.body),
          getMediaFolder(mediaKey),
        );

        await prisma.track.update({
          where: { id: track.id },
          data: {
            hlsReady: true,
            waveformPeaks: result.waveformPeaks,
            duration: result.duration > 0 ? result.duration : track.duration,
          },
        });
        converted++;
      } catch (err) {
        failures.push(
          `${track.title}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const remaining = await prisma.track.count({ where: { hlsReady: false } });

    await recordRun(userId, "maintenance.backfill_hls", {
      converted,
      failed: failures.length,
      remaining,
    });

    if (tracks.length === 0) {
      return { ok: true, message: "All tracks are already HLS-ready." };
    }

    return {
      ok: failures.length === 0,
      message: `${converted} converted, ${failures.length} failed. ${remaining} left.`,
      details: failures.slice(0, 5),
    };
  }

  return { ok: false, message: "Unknown action" };
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "warn" | "ok" }) {
  return (
    <div className="flex-1 min-w-32">
      <p className="text-xs text-theme-muted mb-1">{label}</p>
      <p
        className={`text-2xl font-semibold ${
          tone === "warn" ? "text-yellow-400" : tone === "ok" ? "text-green-400" : ""
        }`}
      >
        {value}
      </p>
    </div>
  );
}

function JobResult({ data }: { data: { ok: boolean; message: string; details?: string[] } | undefined }) {
  if (!data) return null;
  return (
    <div className="mt-4 text-sm">
      <p className={data.ok ? "text-green-400" : "text-yellow-400"}>{data.message}</p>
      {data.details && data.details.length > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-theme-muted font-mono">
          {data.details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function MaintenancePage({ loaderData }: Route.ComponentProps) {
  const { passwords, hls, batchSizes } = loaderData;
  const passwordFetcher = useFetcher<typeof action>();
  const hlsFetcher = useFetcher<typeof action>();

  useEffect(() => {
    const res = passwordFetcher.data;
    if (res) toast[res.ok ? "success" : "warning"](res.message);
  }, [passwordFetcher.data]);

  useEffect(() => {
    const res = hlsFetcher.data;
    if (res) toast[res.ok ? "success" : "warning"](res.message);
  }, [hlsFetcher.data]);

  const passwordsPending = passwords.plaintext + passwords.staleKey;
  const isEncrypting = passwordFetcher.state !== "idle";
  const isConverting = hlsFetcher.state !== "idle";

  return (
    <div className="container mx-auto px-4 py-8 space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Maintenance</h2>
        <p className="text-sm text-theme-secondary mt-1">
          Backfill jobs for rows written before a feature existed. Each run
          processes one batch and reports what is left — run it again until
          nothing remains.
        </p>
      </div>

      {/* Lobby password encryption */}
      <div className="card p-6">
        <h3 className="text-lg font-semibold mb-1">Lobby password encryption</h3>
        <p className="text-sm text-theme-secondary mb-4">
          Encrypts legacy plaintext passwords and re-encrypts rows still under a
          retired key. This is step 3 of the key-rotation runbook: until it
          reports zero remaining, the old{" "}
          <code className="font-mono text-xs">LOBBY_PASSWORD_KEY_*</code> must
          stay in the environment or those lobbies become unreadable.
        </p>

        {passwords.keyError ? (
          <p className="text-sm text-red-400">{passwords.keyError}</p>
        ) : (
          <>
            <p className="text-xs text-theme-muted mb-3">
              Active key:{" "}
              <code className="font-mono">{passwords.activeKeyId}</code>
            </p>
            <div className="flex flex-wrap gap-6">
              <Stat label="With a password" value={passwords.total} />
              <Stat
                label="Plaintext"
                value={passwords.plaintext}
                tone={passwords.plaintext > 0 ? "warn" : undefined}
              />
              <Stat
                label="Under a retired key"
                value={passwords.staleKey}
                tone={passwords.staleKey > 0 ? "warn" : undefined}
              />
              <Stat label="Current" value={passwords.current} tone="ok" />
            </div>

            <div className="mt-5 flex items-center gap-3">
              <passwordFetcher.Form method="post">
                <input type="hidden" name="intent" value="encrypt-passwords" />
                <button
                  type="submit"
                  disabled={isEncrypting || passwordsPending === 0}
                  className="px-4 py-2 btn-primary rounded-lg transition disabled:opacity-50 cursor-pointer"
                >
                  {isEncrypting
                    ? "Working..."
                    : passwordsPending === 0
                      ? "Nothing to do"
                      : `Process ${Math.min(passwordsPending, batchSizes.passwords)}`}
                </button>
              </passwordFetcher.Form>
              {passwordsPending > batchSizes.passwords && (
                <span className="text-xs text-theme-muted">
                  {passwordsPending} pending, {batchSizes.passwords} per run
                </span>
              )}
            </div>
            <JobResult data={passwordFetcher.data} />
          </>
        )}
      </div>

      {/* HLS backfill */}
      <div className="card p-6">
        <h3 className="text-lg font-semibold mb-1">HLS stream backfill</h3>
        <p className="text-sm text-theme-secondary mb-4">
          Generates HLS segments and waveform peaks for tracks uploaded before
          transcoding was wired into the upload path. New uploads are handled
          automatically.
        </p>

        <div className="flex flex-wrap gap-6">
          <Stat label="Tracks" value={hls.total} />
          <Stat
            label="Missing HLS"
            value={hls.pending}
            tone={hls.pending > 0 ? "warn" : undefined}
          />
          <Stat label="Ready" value={hls.total - hls.pending} tone="ok" />
        </div>

        <div className="mt-5 flex items-center gap-3">
          <hlsFetcher.Form method="post">
            <input type="hidden" name="intent" value="backfill-hls" />
            <button
              type="submit"
              disabled={isConverting || hls.pending === 0}
              className="px-4 py-2 btn-primary rounded-lg transition disabled:opacity-50 cursor-pointer"
            >
              {isConverting
                ? "Transcoding..."
                : hls.pending === 0
                  ? "Nothing to do"
                  : `Process ${Math.min(hls.pending, batchSizes.hls)}`}
            </button>
          </hlsFetcher.Form>
          {hls.pending > batchSizes.hls && (
            <span className="text-xs text-theme-muted">
              {hls.pending} pending, {batchSizes.hls} per run (transcoding is slow)
            </span>
          )}
        </div>
        <JobResult data={hlsFetcher.data} />
      </div>
    </div>
  );
}
