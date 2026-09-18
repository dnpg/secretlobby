// Lobby password encryption at rest.
// -----------------------------------------------------------------------------
// The lobby `password` column was historically stored as plaintext. Lobby
// passwords are *shared* secrets a band hands out to fans — the admin needs
// to retrieve and re-share them — so we can't one-way hash. Instead we
// encrypt with AES-256-GCM under a server-side key.
//
// This is a thin wrapper over the generic AEAD helper in aead.server.ts —
// see that file for the wire format, key-loading rules, and rotation
// runbook mechanics. This file only pins the env var names lobby passwords
// use and adds the constant-time-ish `verifyLobbyPassword` convenience.
//
// Stored format:  enc:v1:<keyId>:<base64(iv || ciphertext || authTag)>
//
// Environment configuration:
//
//   LOBBY_PASSWORD_KEY_<id>            base64 of 32 random bytes per key
//                                       (one or more, e.g. _2026q2, _legacy)
//   LOBBY_PASSWORD_ACTIVE_KEY_ID       which key new writes use
//
// Rotation runbook:
//
//   1. Add LOBBY_PASSWORD_KEY_<new-id> alongside the existing key vars.
//   2. Flip LOBBY_PASSWORD_ACTIVE_KEY_ID to the new id. Deploy.
//   3. In super-admin, open /maintenance and run "Lobby password
//      encryption" until it reports 0 remaining. It walks rows encrypted
//      under the old key, decrypts them with that key (still in env), and
//      rewrites under the active key, one batch per click.
//   4. Only once it reports nothing left may the old
//      LOBBY_PASSWORD_KEY_<old-id> be removed from env — pulling it early
//      makes the not-yet-rotated lobbies permanently unreadable.
//
// Threat covered:
//   - DB-only leak: ciphertext without the env keys is unreadable.
//   - Storage tampering: GCM rejects modified ciphertext.
//
// Threat NOT covered (out of scope):
//   - Combined DB + env leak: an attacker holding both can decrypt. At
//     that point they own the system.
//   - At-rest secrets management on the host: that's a deployment
//     concern, not this helper's. See packages/auth/src/lobby-password
//     comment in the README for the KMS upgrade path.

import { createAead } from "./aead.server.js";

const lobbyPasswordAead = createAead({
  envPrefix: "LOBBY_PASSWORD_KEY_",
  activeKeyEnv: "LOBBY_PASSWORD_ACTIVE_KEY_ID",
  testKeyId: "test",
});

/** True when `stored` looks encrypted under the current scheme. */
export function isEncryptedLobbyPassword(stored: string): boolean {
  return lobbyPasswordAead.isEncrypted(stored);
}

/**
 * Returns the key id embedded in an encrypted value, or null if the
 * value is empty, legacy plaintext, or malformed. Used by the
 * encrypt-lobby-passwords script to decide whether a row needs to be
 * re-encrypted under a new active key during rotation.
 */
export function getEncryptedKeyId(stored: string): string | null {
  return lobbyPasswordAead.getEncryptedKeyId(stored);
}

/** The current active key id (the one used for new writes). */
export function getActiveKeyId(): string {
  return lobbyPasswordAead.getActiveKeyId();
}

/**
 * Encrypt a lobby password for storage under the active key.
 *
 * Empty string in → empty string out, so "no password set" stays "no
 * password set" without any wrapping bytes.
 */
export function encryptLobbyPassword(plaintext: string): string {
  return lobbyPasswordAead.encrypt(plaintext);
}

/**
 * Decrypt a stored lobby password back to plaintext.
 *
 * Legacy plaintext values (no `enc:v1:` prefix) are returned as-is so the
 * dual-read window during the initial migration doesn't break
 * authentication. After encrypt-lobby-passwords has run, every non-empty
 * stored value should be prefixed.
 *
 * Throws when a value is prefixed but malformed, references an unknown
 * key id, or fails authentication. Callers in the auth path should catch
 * via verifyLobbyPassword (which swallows errors as "wrong password")
 * rather than letting decryption faults bubble up.
 */
export function decryptLobbyPassword(stored: string): string {
  return lobbyPasswordAead.decrypt(stored);
}

/**
 * Constant-time-ish compare of a submitted password against a stored
 * (possibly encrypted, possibly legacy plaintext) value. Returns false
 * for any decryption failure rather than throwing — the auth path
 * shouldn't 500 on a malformed value, it should reject the attempt.
 */
export function verifyLobbyPassword(submitted: string, stored: string): boolean {
  if (!stored) return false;
  try {
    const expected = decryptLobbyPassword(stored);
    if (expected.length !== submitted.length) return false;
    let mismatch = 0;
    for (let i = 0; i < expected.length; i++) {
      mismatch |= expected.charCodeAt(i) ^ submitted.charCodeAt(i);
    }
    return mismatch === 0;
  } catch {
    return false;
  }
}
