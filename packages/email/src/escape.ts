/**
 * Escape a value for interpolation into HTML text or a double-quoted
 * attribute. Every value that reaches an email template from a user, a
 * lobby/account name or a URL must go through this — email clients render
 * the markup, so an unescaped `<a href=...>` in a lobby name becomes a
 * phishing link inside a mail sent from our domain.
 */
export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
