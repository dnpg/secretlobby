import { describe, it, expect } from "vitest";
import { createAead } from "../aead.server";
import {
  encryptLobbyPassword,
  decryptLobbyPassword,
  isEncryptedLobbyPassword,
  getEncryptedKeyId,
  getActiveKeyId,
} from "../lobby-password.server";

// NODE_ENV is "test" under vitest, so createAead uses its deterministic
// test-mode key (id "test") rather than requiring the *_KEY_<id> /
// *_ACTIVE_KEY_ID env vars to be set.

describe("createAead", () => {
  const aead = createAead({
    envPrefix: "SOME_THING_KEY_",
    activeKeyEnv: "SOME_THING_ACTIVE_KEY_ID",
  });

  it("round-trips a plaintext value", () => {
    const stored = aead.encrypt("hunter2");
    expect(stored.startsWith("enc:v1:")).toBe(true);
    expect(aead.isEncrypted(stored)).toBe(true);
    expect(aead.decrypt(stored)).toBe("hunter2");
  });

  it("round-trips an empty string as an empty string, unprefixed", () => {
    const stored = aead.encrypt("");
    expect(stored).toBe("");
    expect(aead.isEncrypted(stored)).toBe(false);
    expect(aead.decrypt(stored)).toBe("");
  });

  it("embeds the active key id and exposes it via getEncryptedKeyId/getActiveKeyId", () => {
    const stored = aead.encrypt("some-secret");
    const activeId = aead.getActiveKeyId();
    expect(aead.getEncryptedKeyId(stored)).toBe(activeId);
  });

  it("returns null from getEncryptedKeyId for legacy plaintext / malformed values", () => {
    expect(aead.getEncryptedKeyId("plain-legacy-value")).toBeNull();
    expect(aead.getEncryptedKeyId("")).toBeNull();
    expect(aead.getEncryptedKeyId("enc:v1:")).toBeNull();
  });

  it("passes legacy plaintext (no enc:v1: prefix) through decrypt unchanged", () => {
    expect(aead.decrypt("plain-legacy-value")).toBe("plain-legacy-value");
  });

  it("throws when decrypting a value that references an unknown key id", () => {
    const stored = aead.encrypt("some-secret");
    const activeId = aead.getActiveKeyId();
    const tampered = stored.replace(`enc:v1:${activeId}:`, "enc:v1:nonexistent-key:");
    expect(() => aead.decrypt(tampered)).toThrow(/unknown key id/i);
  });

  it("throws when the ciphertext/tag payload has been tampered with", () => {
    const stored = aead.encrypt("some-secret");
    const [prefix, version, keyId, payload] = stored.split(":");
    const buf = Buffer.from(payload, "base64");
    // Flip a byte well inside the ciphertext (past the 12-byte IV) so GCM
    // auth-tag verification fails on decrypt.
    buf[20] ^= 0xff;
    const tampered = `${prefix}:${version}:${keyId}:${buf.toString("base64")}`;
    expect(() => aead.decrypt(tampered)).toThrow();
  });

  it("throws when the payload is truncated", () => {
    const stored = aead.encrypt("some-secret");
    const [prefix, version, keyId] = stored.split(":");
    const truncated = `${prefix}:${version}:${keyId}:${Buffer.from("short").toString("base64")}`;
    expect(() => aead.decrypt(truncated)).toThrow(/truncated/i);
  });

  it("keeps two instances with different env prefixes independent", () => {
    const other = createAead({
      envPrefix: "OTHER_THING_KEY_",
      activeKeyEnv: "OTHER_THING_ACTIVE_KEY_ID",
    });
    const stored = aead.encrypt("shared-plaintext-in-both");
    // Each createAead() call caches its own key material independently
    // rather than sharing module-level state (in test mode, the
    // fallback-to-random-bytes path means each instance's key differs),
    // so a value encrypted under one instance cannot be decrypted by an
    // unrelated instance even though both use the "test" key id.
    expect(() => other.decrypt(stored)).toThrow();
    // But each instance is internally self-consistent.
    expect(aead.decrypt(stored)).toBe("shared-plaintext-in-both");
    expect(other.decrypt(other.encrypt("own-value"))).toBe("own-value");
  });
});

describe("lobby-password.server (built on createAead)", () => {
  it("still round-trips through encryptLobbyPassword/decryptLobbyPassword", () => {
    const stored = encryptLobbyPassword("correct horse battery staple");
    expect(isEncryptedLobbyPassword(stored)).toBe(true);
    expect(getEncryptedKeyId(stored)).toBe(getActiveKeyId());
    expect(decryptLobbyPassword(stored)).toBe("correct horse battery staple");
  });

  it("still passes empty string through as empty string", () => {
    expect(encryptLobbyPassword("")).toBe("");
    expect(decryptLobbyPassword("")).toBe("");
    expect(isEncryptedLobbyPassword("")).toBe(false);
  });

  it("still passes legacy plaintext through decryptLobbyPassword unchanged", () => {
    expect(decryptLobbyPassword("legacy-plaintext-password")).toBe(
      "legacy-plaintext-password",
    );
  });
});
