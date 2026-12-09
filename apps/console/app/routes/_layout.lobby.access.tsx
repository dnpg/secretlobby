// Lobby access-control admin route.
//
// One question, one answer, one save: "who can listen".
//
// This page used to be two independent forms — a password gate and a
// separate policy/identity form — and the policy form deliberately did not
// touch `passwordRequired`. Choosing "Public" therefore saved the policy and
// left the password gate switched on, so visitors still hit a password wall
// and the setting looked broken. The shared password is now one of the access
// modes in the list rather than an invisible flag beside it.
//
// The `PASSWORD` radio value is UI-only: it maps to
// (accessPolicy = PUBLIC, passwordRequired = true). Every other mode clears
// the gate, which is what makes "Public" actually public.
//
// Invitee management lives in the dedicated Invitations route.

import { useEffect, useState } from "react";
import {
  Form,
  Link,
  useLoaderData,
  useActionData,
  useNavigation,
  redirect,
} from "react-router";
import type { Route } from "./+types/_layout.lobby.access";
import { cn } from "@secretlobby/ui";
import { toast } from "sonner";

function getAccessExplanation(
  policy: "PUBLIC" | "EMAIL_REQUIRED" | "INVITE_ONLY" | "DOMAIN_ALLOWLIST" | "REQUEST_ACCESS",
  email: boolean,
  google: boolean,
): string {
  const both = email && google;

  // Public never signs anyone in: identity flags are cleared on save and
  // ignored by the lobby, so there's no "optional sign-in" variant.
  if (policy === "PUBLIC") {
    return "Anyone can visit your lobby without signing in.";
  }

  if (policy === "EMAIL_REQUIRED") {
    if (!email && !google)
      return "Visitors must provide their email address to enter your lobby.";
    if (both)
      return "Visitors must sign in with either email or Google to access your lobby.";
    if (email)
      return "Visitors must sign in with their email via magic link to access your lobby.";
    return "Visitors must sign in with their Google account to access your lobby.";
  }

  if (policy === "REQUEST_ACCESS") {
    if (both)
      return "Anyone can ask for access; you approve each request. Approved visitors sign in with email or Google.";
    if (email)
      return "Anyone can ask for access and you approve each request. Approved visitors get a magic link by email.";
    if (google)
      return "Anyone can ask for access and you approve each request. Approved visitors sign in with Google.";
    return "Request access is selected but no identity method is enabled. Enable Email or Google so approved visitors can sign in.";
  }

  if (policy === "INVITE_ONLY") {
    if (both)
      return "Only invited people can access. They can sign in with either email or Google.";
    if (email)
      return "Only people you invite will be able to access your lobby. They’ll sign in with a magic link sent to their email.";
    if (google)
      return "Only people you invite can access your lobby. They’ll sign in with their Google account.";
    return "Invite-only is selected but no identity method is enabled. Enable Email or Google so invitees can sign in.";
  }

  // DOMAIN_ALLOWLIST
  if (both)
    return "Only people with email addresses from your allowed domains can access. They can sign in with either email or Google.";
  if (email)
    return "Only people with email addresses from your allowed domains can access. They’ll verify via magic link.";
  if (google)
    return "Only people with Google accounts from your allowed domains can access.";
  return "Domain allowlist is selected but no identity method is enabled. Enable Email or Google so visitors can sign in.";
}

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Access - Admin` }];
}

const REASON_TOASTS: Record<string, string> = {
  identity_required:
    "Non-public lobbies need at least one identity method (Email or Google) enabled.",
  domains_required:
    "Domain allowlist mode needs at least one allowed domain.",
  domain_invalid:
    "One of the domains looks invalid. Use bare hostnames like 'acme.com'.",
  invalid_email: "That email address doesn't look valid.",
};

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getCsrfToken } = await import("@secretlobby/auth");
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { decryptLobbyPassword } = await import("@secretlobby/auth/lobby-password");
  const {
    getLobbyAccessSettings,
  } = await import("~/models/queries/lobby-access.server");

  const { lobby: lobbySummary, permissions } = await requireLobbyPermission(
    request,
    params.lobbyId,
    "canEditSettings",
  );

  const [lobby, csrfToken] = await Promise.all([
    getLobbyAccessSettings(lobbySummary.id),
    getCsrfToken(request),
  ]);
  if (!lobby) {
    throw redirect("/lobbies");
  }

  return {
    lobby: {
      id: lobby.id,
      name: lobby.name,
      title: lobby.title,
      slug: lobby.slug,
      accessPolicy: lobby.accessPolicy as "PUBLIC" | "EMAIL_REQUIRED" | "INVITE_ONLY" | "DOMAIN_ALLOWLIST" | "REQUEST_ACCESS",
      identityEmail: lobby.identityEmail,
      identityGoogle: lobby.identityGoogle,
      passwordRequired: lobby.passwordRequired,
      passwordValue: decryptLobbyPassword(lobby.password || ""),
      allowedDomains: lobby.allowedDomains,
    },
    csrfToken,
    permissions,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { requireLobbyPermission } = await import("@secretlobby/auth/lobby-permissions");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { getLobbyAccessSettings } = await import(
    "~/models/queries/lobby-access.server"
  );
  const {
    updateLobbyAccessSettings,
  } = await import("~/models/mutations/lobby-access.server");
  const { updateLobbyPassword } = await import("~/models/mutations/lobby.server");
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:lobby-access" });

  await csrfProtect(request);

  const { lobby: lobbySummary } = await requireLobbyPermission(
    request,
    params.lobbyId,
    "canEditSettings",
  );
  const lobbyId = lobbySummary.id;

  const lobby = await getLobbyAccessSettings(lobbyId);
  if (!lobby) {
    return { error: "Lobby not found" };
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  try {
    switch (intent) {
      // One save owns the whole access decision. The password used to be a
      // separate form that this branch deliberately left alone, so choosing
      // "Public" saved the policy while the password gate stayed on and
      // visitors still hit a password wall.
      case "update-settings": {
        const accessPolicy = (formData.get("accessPolicy") as string) || "PUBLIC";
        const identityEmail = formData.get("identityEmail") === "on";
        const identityGoogle = formData.get("identityGoogle") === "on";
        const passwordRequired = formData.get("passwordRequired") === "on";
        const password = (formData.get("password") as string) || "";
        // Domain list comes from a single textarea (one per line).
        const allowedDomains = ((formData.get("allowedDomains") as string) || "")
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);

        if (
          accessPolicy !== "PUBLIC" &&
          accessPolicy !== "EMAIL_REQUIRED" &&
          accessPolicy !== "INVITE_ONLY" &&
          accessPolicy !== "DOMAIN_ALLOWLIST" &&
          accessPolicy !== "REQUEST_ACCESS"
        ) {
          return { error: "Invalid access policy" };
        }

        if (passwordRequired && !password.trim()) {
          return { error: "Set a password, or turn the password gate off." };
        }

        const result = await updateLobbyAccessSettings(lobbyId, {
          accessPolicy,
          identityEmail,
          identityGoogle,
          passwordRequired,
          allowedDomains,
        });
        if (!result.ok) {
          return { error: REASON_TOASTS[result.error] || "Update failed" };
        }

        // Clear the stored password when the gate is off. Leaving it behind is
        // what let the old lazy backfill in apps/lobby turn the gate back on.
        await updateLobbyPassword(lobbyId, passwordRequired ? password : "");

        return { success: "Access settings saved" };
      }

      default:
        return { error: "Invalid action" };
    }
  } catch (error) {
    logger.error({ error: formatError(error) }, "Lobby access update error");
    return { error: "Operation failed" };
  }
}

export default function LobbyAccessPage() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  // Local state mirrors the current toggles so the conditional
  // sections (domain editor, invite-only note) appear/disappear
  // without a round-trip. The actual save still goes through the
  // form post.
  const [accessPolicy, setAccessPolicy] = useState(data.lobby.accessPolicy);
  // A PUBLIC lobby may still carry identity flags from before the fix that
  // clears them on save; show them as off, which is how the lobby treats them.
  const loadedPublic = data.lobby.accessPolicy === "PUBLIC";
  const [identityEmail, setIdentityEmail] = useState(!loadedPublic && data.lobby.identityEmail);
  const [identityGoogle, setIdentityGoogle] = useState(!loadedPublic && data.lobby.identityGoogle);
  const [passwordRequired, setPasswordRequired] = useState(data.lobby.passwordRequired);
  const [passwordValue] = useState(data.lobby.passwordValue);
  const [allowedDomainsText, setAllowedDomainsText] = useState(
    data.lobby.allowedDomains.join("\n"),
  );

  // Inline validation hint — surfaced as a banner on the settings card.
  const settingsValidationError =
    passwordRequired && passwordValue.trim().length === 0
      ? "Set a shared password, or choose a different access mode."
      : accessPolicy !== "PUBLIC" && accessPolicy !== "EMAIL_REQUIRED" && !identityEmail && !identityGoogle
      ? "Non-public lobbies need at least Email or Google sign-in enabled."
      : accessPolicy === "DOMAIN_ALLOWLIST" &&
          allowedDomainsText.trim().length === 0
        ? "Domain allowlist needs at least one domain."
        : null;

  useEffect(() => {
    if (actionData?.success) toast.success(actionData.success);
    if (actionData?.error) toast.error(actionData.error);
  }, [actionData]);

  const accessExplanation = getAccessExplanation(accessPolicy, identityEmail, identityGoogle);

  return (
    <div className="space-y-8">
      <section className="bg-theme-secondary rounded-xl p-6 border border-theme">
        <h2 className="text-lg font-semibold mb-2">Who can listen</h2>
        <p className="text-sm text-theme-secondary mb-6">
          One choice decides who gets in. Everything on this page saves
          together.
        </p>

        <Form method="post" className="space-y-6">
          <input type="hidden" name="_csrf" value={data.csrfToken} />
          <input type="hidden" name="intent" value="update-settings" />
          {accessPolicy === "EMAIL_REQUIRED" && (
            <input type="hidden" name="identityEmail" value="on" />
          )}
          {/* The gate is driven by the radio choice above, not a stray
              checkbox, so "Public" can never leave a password wall behind. */}
          <input
            type="hidden"
            name="passwordRequired"
            value={passwordRequired ? "on" : "off"}
          />

          <div className="md:grid md:grid-cols-2 gap-6">
            <div className="space-y-6">
              {/* Identity methods */}
              <fieldset>
                <legend className="text-sm font-medium mb-3">Identity methods</legend>
                <div className="space-y-3">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      name="identityEmail"
                      checked={identityEmail || accessPolicy === "EMAIL_REQUIRED"}
                      disabled={accessPolicy === "EMAIL_REQUIRED" || accessPolicy === "PUBLIC"}
                      onChange={(e) => setIdentityEmail(e.target.checked)}
                      className="mt-1 accent-[var(--color-accent)] cursor-pointer disabled:opacity-60"
                    />
                    <div>
                      <div className="text-sm font-medium">Email magic link</div>
                      <div className="text-xs text-theme-muted">
                        Visitors enter their email and receive a one-time sign-in link.
                      </div>
                    </div>
                  </label>
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      name="identityGoogle"
                      checked={identityGoogle}
                      disabled={accessPolicy === "PUBLIC"}
                      onChange={(e) => setIdentityGoogle(e.target.checked)}
                      className="mt-1 accent-[var(--color-accent)] cursor-pointer disabled:opacity-60"
                    />
                    <div>
                      <div className="text-sm font-medium">Sign in with Google</div>
                      <div className="text-xs text-theme-muted">
                        Visitors use their Google account. Requires Google OAuth to be configured on the platform.
                      </div>
                    </div>
                  </label>
                </div>
              </fieldset>

              {/* Access policy */}
              <fieldset>
                <legend className="text-sm font-medium mb-3">Access policy</legend>
                <div className="space-y-3">
                  {(
                    [
                      {
                        value: "PUBLIC",
                        label: "Public",
                        desc: "Anyone with the link can listen. No password, no sign-in.",
                      },
                      {
                        value: "PASSWORD",
                        label: "Password",
                        desc: "Anyone with the link and the password you share.",
                      },
                      {
                        value: "EMAIL_REQUIRED",
                        label: "Email required",
                        desc: "Visitors enter their email to get in. Any address works — you see who listened.",
                      },
                      {
                        value: "INVITE_ONLY",
                        label: "Invite only",
                        desc: "Only addresses you invite. Manage the list in the Invitations tab.",
                      },
                      {
                        value: "REQUEST_ACCESS",
                        label: "Request access",
                        desc: "Anyone can ask to be let in; you approve or deny each request.",
                      },
                      {
                        value: "DOMAIN_ALLOWLIST",
                        label: "Work domain",
                        desc: "Only people whose email is on a domain you list, e.g. everyone at a label.",
                      },
                    ] as const
                  ).map((opt) => (
                    <label
                      key={opt.value}
                      className="flex items-start gap-3 cursor-pointer"
                    >
                      <input
                        type="radio"
                        name="accessPolicy"
                        value={opt.value === "PASSWORD" ? "PUBLIC" : opt.value}
                        checked={
                          opt.value === "PASSWORD"
                            ? accessPolicy === "PUBLIC" && passwordRequired
                            : accessPolicy === opt.value &&
                              !(opt.value === "PUBLIC" && passwordRequired)
                        }
                        onChange={() => {
                          if (opt.value === "PASSWORD") {
                            setAccessPolicy("PUBLIC");
                            setPasswordRequired(true);
                            // Password mode is PUBLIC + gate: no identity.
                            setIdentityEmail(false);
                            setIdentityGoogle(false);
                            return;
                          }
                          setAccessPolicy(opt.value);
                          // Public means no sign-in. Clear the identity
                          // methods so a previous "Email required" choice
                          // doesn't linger (the server clears them too).
                          if (opt.value === "PUBLIC") {
                            setIdentityEmail(false);
                            setIdentityGoogle(false);
                          }
                          // Only the PASSWORD mode turns the gate on. Picking
                          // any other mode clears it, so "Public" really is
                          // public.
                          setPasswordRequired(false);
                          if (opt.value === "EMAIL_REQUIRED") {
                            setIdentityEmail(true);
                          }
                        }}
                        className="mt-1 accent-[var(--color-accent)] cursor-pointer"
                      />
                      <div>
                        <div className="text-sm font-medium">{opt.label}</div>
                        <div className="text-xs text-theme-muted">{opt.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
                {accessPolicy === "EMAIL_REQUIRED" && (
                  <p className="text-xs text-theme-muted mt-2 pl-6">
                    Email identity is always enabled with this policy.
                  </p>
                )}
              </fieldset>

              {/* Shared password — only for the password mode */}
              {passwordRequired && (
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Shared password
                  </label>
                  <input
                    type="text"
                    name="password"
                    defaultValue={data.lobby.passwordValue}
                    placeholder="e.g. backstage-2026"
                    className="w-full px-4 py-2 bg-theme-tertiary rounded-lg border border-theme focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] font-mono"
                  />
                  <p className="text-xs text-theme-muted mt-1">
                    Stored encrypted. Shown here because you need to be able to
                    share it.
                  </p>
                </div>
              )}

              {/* Domain allowlist editor -- only when DOMAIN_ALLOWLIST */}
              {accessPolicy === "DOMAIN_ALLOWLIST" && (
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Allowed domains
                  </label>
                  <textarea
                    name="allowedDomains"
                    value={allowedDomainsText}
                    onChange={(e) => setAllowedDomainsText(e.target.value)}
                    rows={4}
                    placeholder={"acme.com\npartner.io"}
                    className="w-full px-4 py-2 bg-theme-tertiary rounded-lg border border-theme focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] font-mono text-sm"
                  />
                  <p className="text-xs text-theme-muted mt-1">
                    One bare hostname per line. Case-insensitive. Email
                    domains are matched exactly — subdomains are not
                    expanded automatically.
                  </p>
                </div>
              )}
              {accessPolicy !== "DOMAIN_ALLOWLIST" && (
                <input
                  type="hidden"
                  name="allowedDomains"
                  value={allowedDomainsText}
                />
              )}
            </div>

            <div className="mt-6 md:mt-0">
              <div className="bg-theme-tertiary rounded-lg p-4">
                <h3 className="text-sm font-medium mb-2">Current configuration</h3>
                <p className="text-sm text-theme-secondary">{accessExplanation}</p>
              </div>
            </div>
          </div>

          {settingsValidationError && (
            <div className="p-3 rounded-lg bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 text-sm">
              {settingsValidationError}
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || !!settingsValidationError}
            className={cn(
              "px-6 py-2 btn-primary rounded-lg transition disabled:opacity-50",
              isSubmitting || settingsValidationError
                ? "cursor-not-allowed"
                : "cursor-pointer",
            )}
          >
            {isSubmitting ? "Saving..." : "Save access settings"}
          </button>
        </Form>
      </section>

      {accessPolicy === "INVITE_ONLY" && (
        <div className="p-4 rounded-lg bg-theme-tertiary border border-theme text-sm">
          Manage invitations in the{" "}
          <Link
            to="../invitations"
            className="text-[var(--color-brand-red)] hover:underline font-medium cursor-pointer"
          >
            Invitations tab
          </Link>
          .
        </div>
      )}
    </div>
  );
}
