/**
 * Case/whitespace-insensitive email comparison for bearer-token flows
 * (team invites, lobby transfers): a forwarded link must only be redeemable
 * by the address it was sent to. Missing values never match.
 */
export function normalizeEmailForMatch(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function emailsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const na = normalizeEmailForMatch(a);
  const nb = normalizeEmailForMatch(b);
  return na.length > 0 && na === nb;
}
