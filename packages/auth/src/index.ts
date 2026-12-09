// Session management
export {
  getSession,
  createSessionResponse,
  updateSession,
  destroySession,
  isLoggedIn,
  isAdmin,
  isStaff,
  isStaffOwner,
  hasAccountAccess,
  requireAuth,
  requireUserAuth,
  requireAccountAccess,
  requireAdminRole,
  getCsrfToken,
  configureSessionCookie,
  DEFAULT_SESSION_COOKIE_NAME,
  type SessionCookieConfig,
  // Multi-lobby authentication
  logoutFromLobby,
  isAuthenticatedForLobby,
  authenticateForLobby,
  type SessionData,
} from "./session.server.js";

// Password authentication
export {
  hashPassword,
  verifyPassword,
  authenticateWithPassword,
  createUser,
  getUserById,
  addUserToAccount,
  type AuthenticatedUser,
  type AuthResult,
  type CreateUserOptions,
} from "./password.server.js";

// Signup provisioning: account + default lobby with a globally unique
// subdomain slug, inside one transaction (shared by console signup and OAuth).
export {
  provisionAccountWithDefaultLobby,
  runSignupTransaction,
  isUniqueConstraintError,
  type ProvisionAccountInput,
} from "./account-provisioning.server.js";

// Lobby password encryption at rest (separate concern from user-account
// password hashing — lobby passwords are shared secrets, see the file
// for the threat model).
export {
  encryptLobbyPassword,
  decryptLobbyPassword,
  verifyLobbyPassword,
  isEncryptedLobbyPassword,
  getEncryptedKeyId,
  getActiveKeyId,
} from "./lobby-password.server.js";

// Media source-file key encryption at rest. Same AEAD scheme as
// lobby-password.server.ts, independent keyring.
export {
  encryptMediaKey,
  decryptMediaKey,
  isEncryptedMediaKey,
  getMediaKeyActiveKeyId,
} from "./media-key.server.js";

// Generic AEAD factory both of the above are built on — reach for this
// directly to add a new "encrypt at rest under a rotating keyring" column.
export { createAead, type Aead, type AeadOptions } from "./aead.server.js";

// Lobby access control (identity + policy + magic-link lifecycle).
// Composes with lobby-password.server.ts.
export {
  LOBBY_MAGIC_LINK_TTL_MS,
  LOBBY_SESSION_TTL_MS,
  LOBBY_PASSWORD_VERIFICATION_TTL_MS,
  normalizeEmail,
  isValidEmailShape,
  extractEmailDomain,
  isDomainAllowed,
  checkLobbyAccess,
  issueLobbyMagicLink,
  consumeLobbyMagicLink,
  touchLobbyUser,
  requestLobbyAccess,
  type LobbyAccessCheck,
  type LobbyAccessShape,
  type IssueMagicLinkOptions,
  type IssuedMagicLink,
  type ConsumeMagicLinkResult,
  type RequestLobbyAccessOptions,
  type RequestLobbyAccessResult,
} from "./lobby-access.server.js";

// Per-lobby authorization: the precedence between AccountUser.role and the
// per-lobby TeamRole booleans. Every /lobby/* loader AND action should use it.
export {
  resolveLobbyPermissions,
  requireLobbyPermission,
  listVisibleLobbyIds,
  type LobbyPermissions,
  type LobbyPermissionName,
  type ResolvedLobbyContext,
  type RequireLobbyResult,
} from "./lobby-permissions.server.js";

// Signed handoff token for lobby Google sign-in (central OAuth callback
// → per-lobby-host finish route). See lobby-oauth.server.ts for the
// threat model.
export {
  signLobbyOAuthHandoff,
  verifyLobbyOAuthHandoff,
  type SignedHandoffInput,
  type VerifyHandoffResult,
} from "./lobby-oauth.server.js";

// OAuth
export {
  getGoogleClient,
  isGoogleConfigured,
  authenticateWithGoogle,
} from "./oauth.server.js";

// Password reset
export {
  generatePasswordResetToken,
  verifyPasswordResetToken,
  resetPassword,
} from "./password-reset.server.js";

// Password validation
export {
  PASSWORD_REQUIREMENTS,
  checkPasswordRequirements,
  passwordSchema,
  resetPasswordSchema,
  forgotPasswordSchema,
  type PasswordRequirement,
} from "./password-validation.js";

// Preview tokens for unpublished lobbies
export {
  generatePreviewToken,
  validatePreviewToken,
} from "./preview.server.js";

// Designer tokens for iframe preview
export {
  generateDesignerToken,
  validateDesignerToken,
  type DesignerPage,
  type DesignerTokenValidationResult,
} from "./designer-token.server.js";

// Re-export arctic utilities for OAuth flows
export { generateState, generateCodeVerifier } from "arctic";
