import { sendMail } from "./transport.js";
import { escapeHtml } from "./escape.js";

// Access-request flow for INVITE_ONLY lobbies that allow visitors to ask
// for access: a visitor submits their email (and optional name/message),
// the lobby's owners get sendLobbyAccessRequestedEmail, and once an owner
// approves the request the visitor gets sendLobbyAccessApprovedEmail with
// their sign-in link.

interface SendLobbyAccessRequestedEmailParams {
  to: string;
  /** Public-facing lobby title, falls back to lobby name. */
  lobbyName: string;
  requesterEmail: string;
  requesterName?: string;
  message?: string;
  /** Absolute URL where an owner can review and approve/deny the request. */
  reviewUrl: string;
  subject?: string;
  html?: string;
}

export async function sendLobbyAccessRequestedEmail({
  to,
  lobbyName,
  requesterEmail,
  requesterName,
  message,
  reviewUrl,
  subject: subjectOverride,
  html: htmlOverride,
}: SendLobbyAccessRequestedEmailParams) {
  const from = process.env.EMAIL_FROM || "SecretLobby <noreply@secretlobby.co>";

  const requesterLabel = requesterName?.trim()
    ? `${escapeHtml(requesterName.trim())} (${escapeHtml(requesterEmail)})`
    : escapeHtml(requesterEmail);
  const lobbyNameHtml = escapeHtml(lobbyName);
  const reviewUrlHtml = escapeHtml(reviewUrl);
  const subject = subjectOverride ?? `New access request for ${lobbyName}`;
  const messageBlock = message?.trim()
    ? `<p style="color: #4a4a6a; line-height: 1.6; background: #f5f5fa; border-radius: 8px; padding: 12px 16px;">"${escapeHtml(message.trim())}"</p>`
    : "";
  const defaultHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 20px;">
        <h2 style="color: #1a1a2e; margin-bottom: 16px;">New access request</h2>
        <p style="color: #4a4a6a; line-height: 1.6;"><strong>${requesterLabel}</strong> is requesting access to <strong>${lobbyNameHtml}</strong>.</p>
        ${messageBlock}
        <div style="text-align: center; margin: 32px 0;">
          <a href="${reviewUrlHtml}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600;">Review request</a>
        </div>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 32px 0;" />
        <p style="color: #9ca3af; font-size: 12px;">If the button doesn't work, copy and paste this link into your browser:<br /><a href="${reviewUrlHtml}" style="color: #2563eb;">${reviewUrlHtml}</a></p>
      </div>
    `;
  const html = htmlOverride ?? defaultHtml;

  await sendMail({ from, to, subject, html });
}

interface SendLobbyAccessApprovedEmailParams {
  to: string;
  /** Public-facing lobby title, falls back to lobby name. */
  lobbyName: string;
  /** Absolute URL containing the single-use sign-in token. */
  magicLinkUrl: string;
  subject?: string;
  html?: string;
}

export async function sendLobbyAccessApprovedEmail({
  to,
  lobbyName,
  magicLinkUrl,
  subject: subjectOverride,
  html: htmlOverride,
}: SendLobbyAccessApprovedEmailParams) {
  const from = process.env.EMAIL_FROM || "SecretLobby <noreply@secretlobby.co>";

  const subject = subjectOverride ?? `You're approved for ${lobbyName}`;
  const lobbyNameHtml = escapeHtml(lobbyName);
  const magicLinkUrlHtml = escapeHtml(magicLinkUrl);
  const defaultHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 20px;">
        <h2 style="color: #1a1a2e; margin-bottom: 16px;">You're approved</h2>
        <p style="color: #4a4a6a; line-height: 1.6;">Your request to access <strong>${lobbyNameHtml}</strong> was approved. Click below to sign in.</p>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${magicLinkUrlHtml}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600;">Open ${lobbyNameHtml}</a>
        </div>
        <p style="color: #4a4a6a; line-height: 1.6; font-size: 14px;">This link only works once. If you need to sign in again later, you can request a new one from the lobby's login page.</p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 32px 0;" />
        <p style="color: #9ca3af; font-size: 12px;">If the button doesn't work, copy and paste this link into your browser:<br /><a href="${magicLinkUrlHtml}" style="color: #2563eb;">${magicLinkUrlHtml}</a></p>
      </div>
    `;
  const html = htmlOverride ?? defaultHtml;

  await sendMail({ from, to, subject, html });
}
