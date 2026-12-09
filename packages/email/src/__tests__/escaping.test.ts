// Every user-/tenant-controlled value interpolated into an email template
// must be HTML-escaped (names, emails, lobby/account names, URLs).
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ mails: [] as { subject: string; html: string }[] }));
vi.mock("../transport.js", () => ({
  sendMail: vi.fn(async (p: { subject: string; html: string }) => {
    sent.mails.push(p);
  }),
}));

import { escapeHtml } from "../escape.js";
import {
  sendLobbyAccessRequestedEmail,
  sendLobbyAccessApprovedEmail,
} from "../lobby-access-request.js";
import { sendLobbyTeamInviteEmail } from "../lobby-team-invite.js";
import {
  sendLobbyTransferRequestEmail,
  sendLobbyTransferAcceptedEmail,
} from "../lobby-transfer-request.js";
import { sendLobbyInvitationEmail } from "../lobby-invitation.js";
import { sendLobbyMagicLinkEmail } from "../lobby-magic-link.js";
import { sendInvitationEmail } from "../invitation.js";
import { sendEmailVerification } from "../email-verification.js";
import { sendPasswordResetEmail } from "../password-reset.js";
import { getAssembledEmail } from "../assemble.js";

const XSS = `<a href="https://evil.example">x</a>'"&`;
const XSS_ESCAPED = escapeHtml(XSS);
const URL_WITH_QUOTE = `https://lobby.example/a?x=1&y="><script>`;

function lastHtml() {
  const mail = sent.mails.at(-1);
  if (!mail) throw new Error("no mail sent");
  return mail.html;
}

function expectNoRawPayload(html: string) {
  expect(html).not.toContain("<a href=\"https://evil.example\">");
  expect(html).not.toContain("<script>");
}

beforeEach(() => {
  sent.mails = [];
});

describe("escapeHtml", () => {
  it("escapes the five HTML-significant characters", () => {
    expect(escapeHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
  });
  it("stringifies numbers and nullish values", () => {
    expect(escapeHtml(7)).toBe("7");
    expect(escapeHtml(undefined)).toBe("");
  });
});

describe("templates escape interpolated values", () => {
  it("access requested: requester name/email, lobby name, message, URL", async () => {
    await sendLobbyAccessRequestedEmail({
      to: "admin@example.com",
      lobbyName: XSS,
      requesterEmail: `x"<b>@example.com`,
      requesterName: XSS,
      message: XSS,
      reviewUrl: URL_WITH_QUOTE,
    });
    const html = lastHtml();
    expectNoRawPayload(html);
    expect(html).toContain(XSS_ESCAPED);
    expect(html).toContain("x&quot;&lt;b&gt;@example.com");
    expect(html).toContain(`href="${escapeHtml(URL_WITH_QUOTE)}"`);
  });

  it("access approved: lobby name + magic link", async () => {
    await sendLobbyAccessApprovedEmail({ to: "a@b.co", lobbyName: XSS, magicLinkUrl: URL_WITH_QUOTE });
    expectNoRawPayload(lastHtml());
    expect(lastHtml()).toContain(XSS_ESCAPED);
  });

  it("team invite: inviter, lobby, role", async () => {
    await sendLobbyTeamInviteEmail({
      to: "a@b.co",
      lobbyName: XSS,
      inviterName: XSS,
      roleName: XSS,
      acceptUrl: URL_WITH_QUOTE,
      expiresAt: new Date(),
    });
    expectNoRawPayload(lastHtml());
  });

  it("transfer request + accepted: account and lobby names", async () => {
    await sendLobbyTransferRequestEmail({
      to: "a@b.co",
      lobbyName: XSS,
      fromAccountName: XSS,
      acceptUrl: URL_WITH_QUOTE,
      expiresAt: new Date(),
    });
    expectNoRawPayload(lastHtml());
    await sendLobbyTransferAcceptedEmail({ to: "a@b.co", lobbyName: XSS, toAccountName: XSS });
    expectNoRawPayload(lastHtml());
  });

  it("lobby invitation + magic link", async () => {
    await sendLobbyInvitationEmail({
      to: "a@b.co",
      lobbyName: XSS,
      invitedByName: XSS,
      invitationUrl: URL_WITH_QUOTE,
    });
    expectNoRawPayload(lastHtml());
    await sendLobbyMagicLinkEmail({
      to: "a@b.co",
      lobbyName: XSS,
      magicLinkUrl: URL_WITH_QUOTE,
      lobbyDisplayHost: XSS,
    });
    expectNoRawPayload(lastHtml());
  });

  it("platform invitation, verification, password reset: user name", async () => {
    await sendInvitationEmail({ to: "a@b.co", inviteUrl: URL_WITH_QUOTE, userName: XSS });
    expectNoRawPayload(lastHtml());
    await sendEmailVerification({ to: "a@b.co", verificationUrl: URL_WITH_QUOTE, userName: XSS });
    expectNoRawPayload(lastHtml());
    await sendPasswordResetEmail({ to: "a@b.co", resetUrl: URL_WITH_QUOTE, userName: XSS });
    expectNoRawPayload(lastHtml());
  });

  it("an explicit html override is passed through untouched", async () => {
    await sendLobbyAccessApprovedEmail({
      to: "a@b.co",
      lobbyName: "L",
      magicLinkUrl: "https://x",
      html: "<b>custom</b>",
    });
    expect(lastHtml()).toBe("<b>custom</b>");
  });
});

describe("getAssembledEmail", () => {
  it("escapes variables in the HTML but not in the plain-text subject", async () => {
    const { subject, html } = await getAssembledEmail("feedback_notification", {
      "user.name": XSS,
      "user.email": "a@b.co",
      "account.name": XSS,
      "feedback.type": "Bug",
      "feedback.subject": `Tom & Jerry <3`,
      "feedback.message": XSS,
      superAdminUrl: "https://admin.example",
    });
    expectNoRawPayload(html);
    expect(html).toContain(XSS_ESCAPED);
    expect(subject).toContain("Tom & Jerry <3");
  });

  it("does not interpret $-patterns in values", async () => {
    const { html } = await getAssembledEmail("feedback_notification", {
      "user.name": "$& $1 $'",
      "user.email": "a@b.co",
      "account.name": "A",
      "feedback.type": "Bug",
      "feedback.subject": "S",
      "feedback.message": "M",
      superAdminUrl: "https://admin.example",
    });
    expect(html).toContain("$&amp; $1 $&#39;");
  });
});
