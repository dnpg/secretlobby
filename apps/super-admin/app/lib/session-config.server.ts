import { createHmac } from "node:crypto";
import { configureSessionCookie } from "@secretlobby/auth";
import { configureCsrf } from "@secretlobby/auth/csrf";

// Super-admin sessions must never be interchangeable with console/lobby
// sessions. All apps share the parent domain and (by default) the
// `secretlobby-session` cookie sealed with SESSION_SECRET, so a console
// session would otherwise be decrypted and trusted here. Super-admin uses
// its own cookie name and its own sealing secret.
export const SUPER_ADMIN_SESSION_COOKIE_NAME = "secretlobby-admin-session";
export const SUPER_ADMIN_SESSION_SECRET_ENV = "SUPER_ADMIN_SESSION_SECRET";

export function getSuperAdminSessionSecret(): string {
  const secret = process.env[SUPER_ADMIN_SESSION_SECRET_ENV];
  if (secret) {
    if (secret.length < 32) {
      throw new Error(
        `${SUPER_ADMIN_SESSION_SECRET_ENV} must be at least 32 characters long (currently ${secret.length}). ` +
          "Generate one with: openssl rand -base64 32",
      );
    }
    if (secret === process.env.SESSION_SECRET) {
      throw new Error(
        `${SUPER_ADMIN_SESSION_SECRET_ENV} must differ from SESSION_SECRET.`,
      );
    }
    return secret;
  }

  // Fail closed in production: no silent fallback to the shared secret.
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `Missing required environment variable: ${SUPER_ADMIN_SESSION_SECRET_ENV} ` +
        "(super-admin session encryption, >= 32 chars, must differ from SESSION_SECRET). " +
        "Generate one with: openssl rand -base64 32",
    );
  }

  // Development convenience only: derive a distinct key from SESSION_SECRET
  // so local setups keep working, while sealed cookies still can't be
  // swapped between console and super-admin.
  const base = process.env.SESSION_SECRET;
  if (!base || base.length < 32) {
    throw new Error(
      `Set ${SUPER_ADMIN_SESSION_SECRET_ENV} (or SESSION_SECRET in development), at least 32 characters.`,
    );
  }
  return createHmac("sha256", base).update("secretlobby:super-admin-session:v1").digest("hex");
}

configureSessionCookie({
  cookieName: SUPER_ADMIN_SESSION_COOKIE_NAME,
  getPassword: getSuperAdminSessionSecret,
});

// CSRF tokens are stateless HMACs. Without this, every app signs them with
// the shared CSRF_SECRET/SESSION_SECRET, so a token minted by the console
// (or lobby) would be accepted by super-admin actions. Bind super-admin
// tokens to the "super-admin" scope and a key derived from the super-admin
// session secret (domain-separated, so the session-sealing key is never used
// directly as an HMAC key for something an attacker can request).
export const SUPER_ADMIN_CSRF_SCOPE = "super-admin";

export function getSuperAdminCsrfSecret(): string {
  return createHmac("sha256", getSuperAdminSessionSecret())
    .update("secretlobby:super-admin-csrf:v1")
    .digest("hex");
}

configureCsrf({
  scope: SUPER_ADMIN_CSRF_SCOPE,
  getSecret: getSuperAdminCsrfSecret,
});
