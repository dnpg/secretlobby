import { sendMail } from "./transport.js";
import { escapeHtml } from "./escape.js";

// Lobby ownership transfer flow: the current owning account requests a
// transfer to another account (sendLobbyTransferRequestEmail, sent to the
// receiving account), and once that account accepts, the original account
// is notified (sendLobbyTransferAcceptedEmail).

interface SendLobbyTransferRequestEmailParams {
  to: string;
  /** Public-facing lobby title, falls back to lobby name. */
  lobbyName: string;
  /** Display name of the account initiating the transfer. */
  fromAccountName: string;
  /** Absolute URL to review and accept the transfer. */
  acceptUrl: string;
  expiresAt: Date;
  subject?: string;
  html?: string;
}

export async function sendLobbyTransferRequestEmail({
  to,
  lobbyName,
  fromAccountName,
  acceptUrl,
  expiresAt,
  subject: subjectOverride,
  html: htmlOverride,
}: SendLobbyTransferRequestEmailParams) {
  const from = process.env.EMAIL_FROM || "SecretLobby <noreply@secretlobby.co>";

  const subject = subjectOverride ?? `${fromAccountName} wants to transfer ${lobbyName} to you`;
  const expiresLabel = escapeHtml(formatExpiry(expiresAt));
  const fromAccountNameHtml = escapeHtml(fromAccountName);
  const lobbyNameHtml = escapeHtml(lobbyName);
  const acceptUrlHtml = escapeHtml(acceptUrl);
  const defaultHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 20px;">
        <h2 style="color: #1a1a2e; margin-bottom: 16px;">Lobby transfer request</h2>
        <p style="color: #4a4a6a; line-height: 1.6;"><strong>${fromAccountNameHtml}</strong> wants to transfer ownership of <strong>${lobbyNameHtml}</strong> to your account.</p>
        <p style="color: #4a4a6a; line-height: 1.6;">Accepting will move the lobby, and everything in it, to your account. ${fromAccountNameHtml} will lose access unless you add them back.</p>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${acceptUrlHtml}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 32px; border-radius: 8px; text-decoration: none; font-weight: 600;">Review transfer</a>
        </div>
        <p style="color: #4a4a6a; line-height: 1.6; font-size: 14px;">This request expires on ${expiresLabel}. If you weren't expecting this, you can safely ignore this email.</p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 32px 0;" />
        <p style="color: #9ca3af; font-size: 12px;">If the button doesn't work, copy and paste this link into your browser:<br /><a href="${acceptUrlHtml}" style="color: #2563eb;">${acceptUrlHtml}</a></p>
      </div>
    `;
  const html = htmlOverride ?? defaultHtml;

  await sendMail({ from, to, subject, html });
}

interface SendLobbyTransferAcceptedEmailParams {
  to: string;
  /** Public-facing lobby title, falls back to lobby name. */
  lobbyName: string;
  /** Display name of the account that accepted the transfer. */
  toAccountName: string;
  subject?: string;
  html?: string;
}

export async function sendLobbyTransferAcceptedEmail({
  to,
  lobbyName,
  toAccountName,
  subject: subjectOverride,
  html: htmlOverride,
}: SendLobbyTransferAcceptedEmailParams) {
  const from = process.env.EMAIL_FROM || "SecretLobby <noreply@secretlobby.co>";

  const subject = subjectOverride ?? `${toAccountName} accepted your transfer of ${lobbyName}`;
  const defaultHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 40px 20px;">
        <h2 style="color: #1a1a2e; margin-bottom: 16px;">Transfer complete</h2>
        <p style="color: #4a4a6a; line-height: 1.6;"><strong>${escapeHtml(toAccountName)}</strong> accepted your transfer of <strong>${escapeHtml(lobbyName)}</strong>. Ownership has moved to their account.</p>
        <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 32px 0;" />
        <p style="color: #9ca3af; font-size: 12px;">If you didn't expect this, contact us at support@secretlobby.co.</p>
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
