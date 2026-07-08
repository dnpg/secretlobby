import crypto from "node:crypto";

import { prisma, type Integration } from "@secretlobby/db";

// ─── Credential encryption (AES-256-GCM) ───────────────────────────────────
//
// Secret credentials (API secret keys, webhook signing secrets) are never
// persisted in plaintext. They are serialized to JSON, encrypted with
// AES-256-GCM, and stored as a single base64 string in `Integration.credentials`.
// The 256-bit key is derived with scrypt from a dedicated env secret so the
// database alone is useless to an attacker.
//
// Set `INTEGRATIONS_ENCRYPTION_KEY` in the environment for a dedicated key.
// We fall back to `SESSION_SECRET` (always present) so the feature works
// out of the box in development, but production SHOULD set a separate key.

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const AAD = Buffer.from("integration-credentials");

function getEncryptionSecret(): string {
  const secret =
    process.env.INTEGRATIONS_ENCRYPTION_KEY || process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error(
      "INTEGRATIONS_ENCRYPTION_KEY (or SESSION_SECRET) is not configured — cannot encrypt integration credentials",
    );
  }
  return secret;
}

function getEncryptionKey(): Buffer {
  // The static salt is fine here: it scopes the derived key to integrations
  // while keeping decryption deterministic across processes.
  return crypto.scryptSync(getEncryptionSecret(), "integrations", KEY_LENGTH);
}

export function encryptCredentials(data: Record<string, string>): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(AAD);

  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return Buffer.concat([iv, encrypted, tag]).toString("base64");
}

export function decryptCredentials(encoded: string): Record<string, string> {
  const key = getEncryptionKey();
  const combined = Buffer.from(encoded, "base64");

  const iv = combined.subarray(0, IV_LENGTH);
  const tag = combined.subarray(-TAG_LENGTH);
  const encrypted = combined.subarray(IV_LENGTH, -TAG_LENGTH);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([
    decipher.update(encrypted),
    decipher.final(),
  ]).toString("utf8");

  return JSON.parse(decrypted);
}

/**
 * Safe decrypt: returns {} instead of throwing if the blob is missing or the
 * key changed (e.g. rotated secret). Callers that render a config form should
 * use this so a key mismatch doesn't 500 the page.
 */
export function getDecryptedCredentials(
  row: Pick<Integration, "credentials">,
): Record<string, string> {
  if (!row.credentials) return {};
  try {
    return decryptCredentials(row.credentials);
  } catch {
    return {};
  }
}

// ─── Queries ────────────────────────────────────────────────────────────────

export function getIntegration(handle: string) {
  return prisma.integration.findUnique({ where: { handle } });
}

export function getAllIntegrations() {
  return prisma.integration.findMany({ orderBy: { name: "asc" } });
}

export type IntegrationStatus =
  | "pending_setup"
  | "active"
  | "error"
  | "disconnected";

// ─── Mutations ───────────────────────────────────────────────────────────────

/**
 * Creates or updates an integration. When `credentials` is provided it is
 * encrypted before being written; omit it to leave the stored secrets
 * untouched (e.g. a config-only update). Every call appends an audit log line.
 */
export async function upsertIntegration({
  handle,
  name,
  provider,
  enabled,
  status,
  config,
  credentials,
  userId,
  logAction,
  logDetails,
}: {
  handle: string;
  name: string;
  provider: string;
  enabled: boolean;
  status?: IntegrationStatus;
  config?: Record<string, unknown>;
  credentials?: Record<string, string>;
  userId?: string;
  logAction?: string;
  logDetails?: Record<string, unknown>;
}) {
  const encryptedCredentials = credentials
    ? encryptCredentials(credentials)
    : undefined;

  const existing = await getIntegration(handle);
  const resolvedStatus: IntegrationStatus =
    status ?? (enabled ? "active" : "pending_setup");

  if (existing) {
    const updated = await prisma.integration.update({
      where: { handle },
      data: {
        enabled,
        status: resolvedStatus,
        ...(config !== undefined ? { config: config as object } : {}),
        ...(encryptedCredentials !== undefined
          ? { credentials: encryptedCredentials }
          : {}),
        ...(!existing.installedAt && enabled
          ? { installedAt: new Date(), installedBy: userId ?? null }
          : {}),
      },
    });

    await logIntegrationAction({
      integrationId: existing.id,
      action: logAction ?? "config_updated",
      status: "success",
      details: logDetails,
      performedBy: userId,
    });

    return updated;
  }

  const created = await prisma.integration.create({
    data: {
      handle,
      name,
      provider,
      status: resolvedStatus,
      enabled,
      config: (config ?? {}) as object,
      credentials: encryptedCredentials ?? null,
      installedAt: enabled ? new Date() : null,
      installedBy: enabled ? (userId ?? null) : null,
    },
  });

  await logIntegrationAction({
    integrationId: created.id,
    action: logAction ?? "activated",
    status: "success",
    details: logDetails,
    performedBy: userId,
  });

  return created;
}

/**
 * Records the result of a connection test / sync. Drives the "active" vs
 * "error" badge on the integrations list.
 */
export async function updateSyncStatus(
  handle: string,
  syncStatus: "success" | "error",
  options: {
    error?: string;
    recordsProcessed?: number;
    performedBy?: string;
    action?: string;
  } = {},
) {
  const existing = await getIntegration(handle);
  if (!existing) return;

  await prisma.integration.update({
    where: { handle },
    data: {
      lastSyncAt: new Date(),
      lastSyncStatus: syncStatus,
      lastSyncError: syncStatus === "error" ? (options.error ?? null) : null,
      // Don't flip an explicitly-disabled integration to active.
      status:
        syncStatus === "error"
          ? "error"
          : existing.enabled
            ? "active"
            : "pending_setup",
    },
  });

  await logIntegrationAction({
    integrationId: existing.id,
    action: options.action ?? "verify",
    status: syncStatus,
    errorMessage: options.error,
    recordsProcessed: options.recordsProcessed,
    performedBy: options.performedBy,
  });
}

export async function deleteIntegration(handle: string): Promise<void> {
  // IntegrationLog + IntegrationEntity cascade-delete via FK.
  await prisma.integration.deleteMany({ where: { handle } });
}

// ─── Audit log ────────────────────────────────────────────────────────────────

export async function logIntegrationAction({
  integrationId,
  action,
  status,
  details,
  recordsProcessed,
  errorMessage,
  performedBy,
}: {
  integrationId: string;
  action: string;
  status: string;
  details?: Record<string, unknown>;
  recordsProcessed?: number;
  errorMessage?: string;
  performedBy?: string;
}) {
  await prisma.integrationLog.create({
    data: {
      integrationId,
      action,
      status,
      details: (details ?? {}) as object,
      recordsProcessed: recordsProcessed ?? null,
      errorMessage: errorMessage ?? null,
      performedBy: performedBy ?? null,
    },
  });
}

export function getIntegrationLogs(integrationId: string, limit = 20) {
  return prisma.integrationLog.findMany({
    where: { integrationId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}
