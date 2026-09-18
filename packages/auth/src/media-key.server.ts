// Media source-file key encryption at rest.
// -----------------------------------------------------------------------------
// Same AEAD scheme as lobby-password.server.ts (see aead.server.ts for the
// wire format and rotation mechanics), applied to a distinct keyring for
// per-media encryption keys.
//
// Environment configuration:
//
//   MEDIA_KEY_ENCRYPTION_KEY_<id>      base64 of 32 random bytes per key
//                                       (one or more, e.g. _2026q2, _legacy)
//   MEDIA_KEY_ACTIVE_KEY_ID            which key new writes use
//
// Rotation runbook: same shape as lobby-password.server.ts — add a new
// MEDIA_KEY_ENCRYPTION_KEY_<id>, flip MEDIA_KEY_ACTIVE_KEY_ID, backfill
// existing rows under the new key, then remove the old key var once
// nothing references it.

import { createAead } from "./aead.server.js";

const mediaKeyAead = createAead({
  envPrefix: "MEDIA_KEY_ENCRYPTION_KEY_",
  activeKeyEnv: "MEDIA_KEY_ACTIVE_KEY_ID",
  testKeyId: "test",
});

/** True when `stored` looks encrypted under the current scheme. */
export function isEncryptedMediaKey(stored: string): boolean {
  return mediaKeyAead.isEncrypted(stored);
}

/** The current active key id (the one used for new writes). */
export function getMediaKeyActiveKeyId(): string {
  return mediaKeyAead.getActiveKeyId();
}

/**
 * Encrypt a media key for storage under the active key.
 *
 * Empty string in → empty string out, so "no key set" stays "no key set"
 * without any wrapping bytes.
 */
export function encryptMediaKey(plaintext: string): string {
  return mediaKeyAead.encrypt(plaintext);
}

/**
 * Decrypt a stored media key back to plaintext.
 *
 * Legacy plaintext values (no `enc:v1:` prefix) are returned as-is so a
 * dual-read window during an initial migration doesn't break things.
 *
 * Throws when a value is prefixed but malformed, references an unknown
 * key id, or fails authentication.
 */
export function decryptMediaKey(stored: string): string {
  return mediaKeyAead.decrypt(stored);
}
