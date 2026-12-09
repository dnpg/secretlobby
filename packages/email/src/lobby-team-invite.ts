import { sendMail } from "./transport.js";
import { escapeHtml } from "./escape.js";

// Used when an account owner/admin invites someone to join a lobby's team
// (e.g. as an editor or viewer). Distinct from sendLobbyInvitationEmail,
// which grants fan-facing lobby *access* — this grants console-side team
// membership on the lobby itself.

interface SendLobbyTeamInviteEmailParams {
  to: string;
  /** Public-facing lobby title, falls back to lobby name. */
  lobbyName: string;
  /** Display name of the person who sent the invite. */
  inviterName: string;
  /** Display label of the role being granted, e.g. "Editor". */
  roleName: string;
  /** Absolute URL containing the single-use invite token. */
  acceptUrl: string;
  expiresAt: Date;
  subject?: string;
  html?: string;
}

export async function sendLobbyTeamInviteEmail({
  to,
  lobbyName,
  inviterName,
  roleName,
  acceptUrl,
  expiresAt,
  subject: subjectOverride,
  html: htmlOverride,
}: SendLobbyTeamInviteEmailParams) {
  const from = process.env.EMAIL_FROM || "SecretLobby <noreply@secretlobby.co>";

  const subject = subjectOverride ?? `${inviterName} invited you to join ${lobbyName}`;
  const expiresLabel = escapeHtml(formatExpiry(expiresAt));
  const acceptUrlHtml = escapeHtml(acceptUrl);
  const defaultHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 20px;">
        <h2 style="color: #1a1a2e; margin-bottom: 16px;">You're invited to the team</h2>
        <p style="color: #4a4a6a; line-height: 1.6;"><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(lobbyName)}</strong> as a <strong>${escapeHtml(roleName)}</strong>.</p>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${acceptUrlHtml}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600;">Accept invitation</a>
        </div>
        <p style="color: #4a4a6a; line-height: 1.6; font-size: 14px;">This invitation expires on ${expiresLabel} and can only be used once.</p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 32px 0;" />
        <p style="color: #9ca3af; font-size: 12px;">If the button doesn't work, copy and paste this link into your browser:<br /><a href="${acceptUrlHtml}" style="color: #2563eb;">${acceptUrlHtml}</a></p>
      </div>
    `;
  const html = htmlOverride ?? defaultHtml;

  await sendMail({ from, to, subject, html });
}

function formatExpiry(date: Date): string {
  return date.toLocaleString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
