// Reusable AES-256-GCM "encrypt at rest under a rotating keyring" helper.
// -----------------------------------------------------------------------------
// Extracted from lobby-password.server.ts, which implements this scheme for
// lobby passwords. Any other "shared secret we must be able to decrypt
// again" column (e.g. media source-file decryption keys) can get its own
// independent keyring + env vars by calling `createAead` with a distinct
// `envPrefix` / `activeKeyEnv` — the instances never share key material.
//
// Stored format:  enc:v1:<keyId>:<base64(iv || ciphertext || authTag)>
//
//   - `enc:v1:` prefix marks an encrypted value so legacy plaintext rows
//     pass through `decrypt` unchanged until a backfill is run. The prefix
//     also leaves room to introduce v2 (e.g. envelope encryption with KMS)
//     later.
//   - `<keyId>` identifies which env var supplied the key used to
//     encrypt this row. Embedding it lets us support multiple live keys
//     during rotation: writers use the active key, readers look up
//     whichever key the row was originally encrypted under.
//   - 12-byte random IV is the GCM-recommended length; collisions are
//     astronomically unlikely so we never reuse one.
//   - 16-byte auth tag detects any tampering.
//
// Environment configuration (per instance, using its configured prefixes):
//
//   <envPrefix><id>            base64 of 32 random bytes per key
//                                (one or more, e.g. _2026q2, _legacy)
//   <activeKeyEnv>              which key new writes use
//
// Rotation runbook:
//
//   1. Add <envPrefix><new-id> alongside the existing key vars.
//   2. Flip <activeKeyEnv> to the new id. Deploy.
//   3. Run whatever backfill walks rows encrypted under the old key,
//      decrypts them with that key (still in env), and rewrites under the
//      active key.
//   4. Only once the backfill reports nothing left may the old
//      <envPrefix><old-id> be removed from env — pulling it early makes
//      the not-yet-rotated rows permanently unreadable.
//
// Threat covered:
//   - DB-only leak: ciphertext without the env keys is unreadable.
//   - Storage tampering: GCM rejects modified ciphertext.
//
// Threat NOT covered (out of scope):
//   - Combined DB + env leak: an attacker holding both can decrypt. At
//     that point they own the system.
//   - At-rest secrets management on the host: that's a deployment
//     concern, not this helper's.

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const PREFIX_V1 = "enc:v1:";
const KEY_BYTES = 32;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// Deterministic test key used only when NODE_ENV === "test" so unit
// tests don't require operators to set the production env vars.
const TEST_KEY_BUF = Buffer.from(
  "test-test-test-test-test-test-test-test-test=",
  "base64",
);

interface KeyMaterial {
  keys: Map<string, Buffer>;
  activeKeyId: string;
}

export interface AeadOptions {
  /** Env var prefix for per-key material, e.g. "LOBBY_PASSWORD_KEY_". */
  envPrefix: string;
  /** Env var name holding the active key id, e.g. "LOBBY_PASSWORD_ACTIVE_KEY_ID". */
  activeKeyEnv: string;
  /**
   * Key id to use for the deterministic test-mode key (NODE_ENV === "test").
   * Defaults to "test".
   */
  testKeyId?: string;
}

export interface Aead {
  /**
   * Encrypt a value for storage under the active key.
   *
   * Empty string in → empty string out, so "no value set" stays "no value
   * set" without any wrapping bytes.
   */
  encrypt(plaintext: string): string;
  /**
   * Decrypt a stored value back to plaintext.
   *
   * Legacy plaintext values (no `enc:v1:` prefix) are returned as-is so a
   * dual-read window during an initial migration doesn't break things.
   *
   * Throws when a value is prefixed but malformed, references an unknown
   * key id, or fails authentication.
   */
  decrypt(stored: string): string;
  /** True when `stored` looks encrypted under the current scheme. */
  isEncrypted(stored: string): boolean;
  /**
   * Returns the key id embedded in an encrypted value, or null if the
   * value is empty, legacy plaintext, or malformed.
   */
  getEncryptedKeyId(stored: string): string | null;
  /** The current active key id (the one used for new writes). */
  getActiveKeyId(): string;
}

/**
 * Build an independent AES-256-GCM encrypt/decrypt pair backed by a
 * rotating keyring loaded from env vars named `<envPrefix><id>` with the
 * active id in `<activeKeyEnv>`. See module doc for the wire format and
 * rotation runbook.
 */
export function createAead(opts: AeadOptions): Aead {
  const { envPrefix, activeKeyEnv } = opts;
  const testKeyId = opts.testKeyId ?? "test";
  const keyEnvPattern = new RegExp(
    `^${escapeRegExp(envPrefix)}([A-Za-z0-9_-]{1,32})$`,
  );

  let cached: KeyMaterial | null = null;

  function loadKeyMaterial(): KeyMaterial {
    if (cached) return cached;

    if (process.env.NODE_ENV === "test") {
      const testKey =
        TEST_KEY_BUF.length === KEY_BYTES ? TEST_KEY_BUF : randomBytes(KEY_BYTES);
      cached = { keys: new Map([[testKeyId, testKey]]), activeKeyId: testKeyId };
      return cached;
    }

    const keys = new Map<string, Buffer>();
    for (const [name, raw] of Object.entries(process.env)) {
      const match = keyEnvPattern.exec(name);
      if (!match || !raw) continue;
      const id = match[1];
      const buf = Buffer.from(raw, "base64");
      if (buf.length !== KEY_BYTES) {
        throw new Error(
          `${name} must decode to ${KEY_BYTES} bytes (got ${buf.length}). ` +
            "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
        );
      }
      keys.set(id, buf);
    }

    if (keys.size === 0) {
      throw new Error(
        `No keys configured. Set at least one ${envPrefix}<id> env var ` +
          "(base64 of 32 random bytes) and set " +
          `${activeKeyEnv} to one of those ids. ` +
          "Generate a key with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
      );
    }

    const activeKeyId = process.env[activeKeyEnv];
    if (!activeKeyId) {
      throw new Error(
        `${activeKeyEnv} is required and must match one of the ` +
          `configured ${envPrefix}<id> env vars. ` +
          `Configured ids: ${[...keys.keys()].join(", ")}`,
      );
    }
    if (!KEY_ID_PATTERN.test(activeKeyId)) {
      throw new Error(
        `${activeKeyEnv}="${activeKeyId}" is not a valid key id ` +
          "(only A-Z, a-z, 0-9, hyphen, and underscore allowed; max 32 chars).",
      );
    }
    if (!keys.has(activeKeyId)) {
      throw new Error(
        `${activeKeyEnv}="${activeKeyId}" has no matching ` +
          `${envPrefix}${activeKeyId} env var.`,
      );
    }

    cached = { keys, activeKeyId };
    return cached;
  }

  function isEncrypted(stored: string): boolean {
    return stored.startsWith(PREFIX_V1);
  }

  function getEncryptedKeyId(stored: string): string | null {
    if (!isEncrypted(stored)) return null;
    const remainder = stored.slice(PREFIX_V1.length);
    const sep = remainder.indexOf(":");
    if (sep <= 0) return null;
    const id = remainder.slice(0, sep);
    return KEY_ID_PATTERN.test(id) ? id : null;
  }

  function getActiveKeyId(): string {
    return loadKeyMaterial().activeKeyId;
  }

  function encrypt(plaintext: string): string {
    if (plaintext === "") return "";

    const { keys, activeKeyId } = loadKeyMaterial();
    const key = keys.get(activeKeyId);
    if (!key) {
      // Defensive — loadKeyMaterial validated this already, but the type
      // narrowing on Map.get is widen.
      throw new Error(`Active key id "${activeKeyId}" missing from key map.`);
    }
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const payload = Buffer.concat([iv, ciphertext, authTag]).toString(
      "base64",
    );
    return `${PREFIX_V1}${activeKeyId}:${payload}`;
  }

  function decrypt(stored: string): string {
    if (stored === "") return "";
    if (!isEncrypted(stored)) {
      return stored;
    }

    const remainder = stored.slice(PREFIX_V1.length);
    const sep = remainder.indexOf(":");
    if (sep <= 0) {
      throw new Error(
        "Encrypted value is missing key id separator. " +
          "Expected format: enc:v1:<keyId>:<base64>",
      );
    }
    const keyId = remainder.slice(0, sep);
    if (!KEY_ID_PATTERN.test(keyId)) {
      throw new Error(`Encrypted value has invalid key id "${keyId}".`);
    }

    const { keys } = loadKeyMaterial();
    const key = keys.get(keyId);
    if (!key) {
      throw new Error(
        `Encrypted value references unknown key id "${keyId}". ` +
          `Add ${envPrefix}${keyId} to env to read this row, or run ` +
          "the rotation script to migrate it under the active key.",
      );
    }

    const payload = Buffer.from(remainder.slice(sep + 1), "base64");
    if (payload.length <= IV_LENGTH + AUTH_TAG_LENGTH) {
      throw new Error("Encrypted value is truncated.");
    }
    const iv = payload.subarray(0, IV_LENGTH);
    const authTag = payload.subarray(payload.length - AUTH_TAG_LENGTH);
    const ciphertext = payload.subarray(
      IV_LENGTH,
      payload.length - AUTH_TAG_LENGTH,
    );

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString("utf8");
  }

  return {
    encrypt,
    decrypt,
    isEncrypted,
    getEncryptedKeyId,
    getActiveKeyId,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
