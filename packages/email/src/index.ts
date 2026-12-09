export { getResendClient } from "./client.js";
export { escapeHtml } from "./escape.js";
export { sendMail, type SendMailParams } from "./transport.js";
export { sendPasswordResetEmail } from "./password-reset.js";
export { sendEmailVerification } from "./email-verification.js";
export { sendInvitationEmail } from "./invitation.js";
export { sendLobbyMagicLinkEmail } from "./lobby-magic-link.js";
export { sendLobbyInvitationEmail } from "./lobby-invitation.js";
export { sendFeedbackNotificationEmail } from "./feedback-notification.js";
export { sendLobbyTeamInviteEmail } from "./lobby-team-invite.js";
export {
  sendLobbyTransferRequestEmail,
  sendLobbyTransferAcceptedEmail,
} from "./lobby-transfer-request.js";
export {
  sendLobbyAccessRequestedEmail,
  sendLobbyAccessApprovedEmail,
} from "./lobby-access-request.js";
export {
  getAssembledEmail,
  type EmailRepository,
  type EmailTemplateRecord,
  type EmailElementRecord,
} from "./assemble.js";
export {
  DEFAULT_EMAIL_HEADER_HTML,
  DEFAULT_EMAIL_FOOTER_HTML,
  DEFAULT_EMAIL_WRAPPER_START,
  DEFAULT_EMAIL_WRAPPER_END,
  DEFAULT_INVITATION_BODY_HTML,
  DEFAULT_EMAIL_VERIFICATION_BODY_HTML,
  DEFAULT_PASSWORD_RESET_BODY_HTML,
  DEFAULT_FEEDBACK_NOTIFICATION_BODY_HTML,
  DEFAULT_EMAIL_SUBJECTS,
} from "./defaults.js";
