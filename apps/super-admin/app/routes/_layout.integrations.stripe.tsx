import { Link, useFetcher, redirect } from "react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { getSession, requireUserAuth, isAdmin } from "@secretlobby/auth";
import type { Route } from "./+types/_layout.integrations.stripe";
import {
  getIntegration,
  getDecryptedCredentials,
  getIntegrationLogs,
  upsertIntegration,
  updateSyncStatus,
  deleteIntegration,
} from "~/models/integrations/integration.server";

const HANDLE = "stripe";
const NAME = "Stripe";

export function meta() {
  return [{ title: "Stripe - Integrations - Super Admin" }];
}

function last4(value: string): string {
  return value.length <= 4 ? value : value.slice(-4);
}

type StripeConfig = {
  mode: "test" | "live";
  publishableKey: string;
  accountName?: string;
  accountId?: string;
};

// Returns a clean config object with no `undefined` values — Prisma rejects
// `undefined` nested inside JSON column inputs, so absent keys are omitted.
function readConfig(raw: unknown): StripeConfig {
  const c = (raw && typeof raw === "object" ? raw : {}) as Partial<StripeConfig>;
  const config: StripeConfig = {
    mode: c.mode === "live" ? "live" : "test",
    publishableKey: c.publishableKey ?? "",
  };
  if (c.accountName) config.accountName = c.accountName;
  if (c.accountId) config.accountId = c.accountId;
  return config;
}

// React Router does not run the parent `_layout` loader for a child route's
// action request, so this route — which holds live payment credentials —
// authorizes every request itself instead of inheriting the layout guard.
async function requireAdminSession(request: Request) {
  const { session } = await getSession(request);

  try {
    requireUserAuth(session, "/login");
  } catch {
    throw redirect("/login");
  }

  if (!isAdmin(session)) {
    throw redirect("/login");
  }

  return session;
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const integration = await getIntegration(HANDLE);
  const config = readConfig(integration?.config);
  const creds = integration ? getDecryptedCredentials(integration) : {};
  const logs = integration
    ? await getIntegrationLogs(integration.id, 10)
    : [];

  return {
    installed: !!integration,
    enabled: integration?.enabled ?? false,
    status: integration?.status ?? "pending_setup",
    lastSyncAt: integration?.lastSyncAt?.toISOString() ?? null,
    lastSyncStatus: integration?.lastSyncStatus ?? null,
    lastSyncError: integration?.lastSyncError ?? null,
    config: {
      mode: config.mode,
      publishableKey: config.publishableKey,
      accountName: config.accountName ?? null,
      accountId: config.accountId ?? null,
    },
    // Never send the actual secrets to the client — only a hint of presence.
    secrets: {
      hasSecretKey: !!creds.secretKey,
      secretKeyHint: creds.secretKey ? last4(creds.secretKey) : null,
      hasWebhookSecret: !!creds.webhookSecret,
    },
    logs: logs.map((l) => ({
      id: l.id,
      action: l.action,
      status: l.status,
      errorMessage: l.errorMessage,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

async function verifyStripeKey(
  secretKey: string,
): Promise<{ ok: true; accountId?: string; accountName?: string } | { ok: false; error: string }> {
  try {
    const res = await fetch("https://api.stripe.com/v1/account", {
      headers: { Authorization: `Bearer ${secretKey}` },
    });
    const body = (await res.json()) as {
      id?: string;
      business_profile?: { name?: string | null };
      settings?: { dashboard?: { display_name?: string | null } };
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        error: body.error?.message ?? `Stripe returned HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      accountId: body.id,
      accountName:
        body.settings?.dashboard?.display_name ??
        body.business_profile?.name ??
        undefined,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error contacting Stripe",
    };
  }
}

export async function action({ request }: Route.ActionArgs) {
  const session = await requireAdminSession(request);
  const userId = session.userId;

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "uninstall") {
    await deleteIntegration(HANDLE);
    throw redirect("/integrations");
  }

  const existing = await getIntegration(HANDLE);
  const existingCreds = existing ? getDecryptedCredentials(existing) : {};

  if (intent === "save") {
    const mode = formData.get("mode") === "live" ? "live" : "test";
    const publishableKey = (
      (formData.get("publishableKey") as string) ?? ""
    ).trim();
    const secretKeyInput = ((formData.get("secretKey") as string) ?? "").trim();
    const webhookSecretInput = (
      (formData.get("webhookSecret") as string) ?? ""
    ).trim();
    const enabled = formData.get("enabled") === "true";

    // Blank secret inputs mean "keep the stored value".
    const secretKey = secretKeyInput || existingCreds.secretKey || "";
    const webhookSecret =
      webhookSecretInput || existingCreds.webhookSecret || "";

    if (enabled && !secretKey) {
      return {
        success: false,
        message: "A Stripe secret key is required before enabling the integration",
      };
    }

    const credentials: Record<string, string> = {};
    if (secretKey) credentials.secretKey = secretKey;
    if (webhookSecret) credentials.webhookSecret = webhookSecret;

    await upsertIntegration({
      handle: HANDLE,
      name: NAME,
      provider: HANDLE,
      enabled,
      status: enabled ? "active" : "pending_setup",
      config: { ...readConfig(existing?.config), mode, publishableKey },
      // Only pass credentials when we actually have something to store, so a
      // config-only edit doesn't wipe existing secrets.
      credentials:
        Object.keys(credentials).length > 0 ? credentials : undefined,
      userId,
      logAction: "config_updated",
      logDetails: { mode, enabled },
    });

    return { success: true, message: "Stripe settings saved" };
  }

  if (intent === "verify") {
    const secretKey = existingCreds.secretKey;
    if (!secretKey) {
      return {
        success: false,
        message: "Save a secret key before testing the connection",
      };
    }
    const result = await verifyStripeKey(secretKey);
    if (result.ok) {
      // Cache the resolved account identity in config for display.
      await upsertIntegration({
        handle: HANDLE,
        name: NAME,
        provider: HANDLE,
        enabled: existing?.enabled ?? false,
        status: existing?.enabled ? "active" : "pending_setup",
        config: {
          ...readConfig(existing?.config),
          ...(result.accountId ? { accountId: result.accountId } : {}),
          ...(result.accountName ? { accountName: result.accountName } : {}),
        },
        userId,
        logAction: "verify_config_cache",
      });
      await updateSyncStatus(HANDLE, "success", {
        performedBy: userId,
        action: "verify",
      });
      return {
        success: true,
        message: result.accountName
          ? `Connected to Stripe account "${result.accountName}"`
          : "Successfully connected to Stripe",
      };
    }
    await updateSyncStatus(HANDLE, "error", {
      error: result.error,
      performedBy: userId,
      action: "verify",
    });
    return { success: false, message: `Connection failed: ${result.error}` };
  }

  return { success: false, message: "Unknown action" };
}

export default function StripeIntegrationPage({
  loaderData,
}: Route.ComponentProps) {
  const data = loaderData;
  const saveFetcher = useFetcher<typeof action>();
  const verifyFetcher = useFetcher<typeof action>();
  const uninstallFetcher = useFetcher<typeof action>();

  const [enabled, setEnabled] = useState(data.enabled);

  useEffect(() => {
    const res = saveFetcher.data;
    if (res?.success && res.message) toast.success(res.message);
    else if (res && !res.success && res.message) toast.error(res.message);
  }, [saveFetcher.data]);

  useEffect(() => {
    const res = verifyFetcher.data;
    if (res?.success && res.message) toast.success(res.message);
    else if (res && !res.success && res.message) toast.error(res.message);
  }, [verifyFetcher.data]);

  const isSaving = saveFetcher.state === "submitting";
  const isVerifying = verifyFetcher.state === "submitting";

  return (
    <div className="container mx-auto px-4 py-8 max-w-3xl">
      {/* Breadcrumb */}
      <div className="mb-6 text-sm text-theme-muted">
        <Link to="/integrations" className="hover:text-theme-primary cursor-pointer">
          Integrations
        </Link>
        <span className="mx-2">/</span>
        <span className="text-theme-secondary">Stripe</span>
      </div>

      {/* Header */}
      <div className="flex items-center gap-3 mb-8">
        <div className="h-12 w-12 rounded-lg bg-theme-tertiary flex items-center justify-center">
          <img
            src="/integration-stripe.svg"
            alt="Stripe"
            className="h-6 w-auto"
          />
        </div>
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-2xl font-bold">Stripe</h2>
            {data.enabled && data.status === "active" ? (
              <span className="px-2 py-0.5 text-xs rounded-full bg-green-500/20 text-[var(--color-success)]">
                Active
              </span>
            ) : data.status === "error" ? (
              <span className="px-2 py-0.5 text-xs rounded-full bg-red-500/20 text-red-400">
                Error
              </span>
            ) : (
              <span className="px-2 py-0.5 text-xs rounded-full bg-yellow-500/20 text-yellow-400">
                Needs setup
              </span>
            )}
          </div>
          <p className="text-sm text-theme-secondary">
            Accept payments and run subscription billing through Stripe.
          </p>
        </div>
      </div>

      {/* Connection status */}
      {data.config.accountName && (
        <div className="card p-4 mb-6">
          <p className="text-sm">
            <span className="text-theme-muted">Connected account:</span>{" "}
            <span className="font-medium">{data.config.accountName}</span>
            {data.config.accountId && (
              <span className="text-theme-muted"> ({data.config.accountId})</span>
            )}
          </p>
        </div>
      )}

      {/* Settings form */}
      <div className="card p-6 mb-6">
        <h3 className="text-lg font-semibold mb-4">API Credentials</h3>
        <p className="text-theme-secondary text-sm mb-6">
          Find these in your{" "}
          <a
            href="https://dashboard.stripe.com/apikeys"
            target="_blank"
            rel="noreferrer"
            className="text-(--color-brand-red) hover:underline cursor-pointer"
          >
            Stripe Dashboard → Developers → API keys
          </a>
          . Secret keys are encrypted before being stored.
        </p>

        <saveFetcher.Form method="post" className="space-y-5">
          <input type="hidden" name="intent" value="save" />
          <input type="hidden" name="enabled" value={enabled ? "true" : "false"} />

          {/* Mode */}
          <div>
            <label className="block text-sm font-medium text-theme-secondary mb-1">
              Mode
            </label>
            <select
              name="mode"
              defaultValue={data.config.mode}
              className="w-full md:w-48 px-3 py-2 bg-theme-primary border border-theme rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] cursor-pointer"
            >
              <option value="test">Test</option>
              <option value="live">Live</option>
            </select>
          </div>

          {/* Publishable key */}
          <div>
            <label className="block text-sm font-medium text-theme-secondary mb-1">
              Publishable key
            </label>
            <input
              type="text"
              name="publishableKey"
              defaultValue={data.config.publishableKey}
              placeholder="pk_test_..."
              className="w-full px-3 py-2 bg-theme-primary border border-theme rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] font-mono text-sm"
            />
            <p className="text-xs text-theme-muted mt-1">
              Safe to expose publicly — used by the client checkout.
            </p>
          </div>

          {/* Secret key */}
          <div>
            <label className="block text-sm font-medium text-theme-secondary mb-1">
              Secret key
            </label>
            <input
              type="password"
              name="secretKey"
              autoComplete="off"
              placeholder={
                data.secrets.hasSecretKey
                  ? `•••••••••••• ${data.secrets.secretKeyHint} (leave blank to keep)`
                  : "sk_test_..."
              }
              className="w-full px-3 py-2 bg-theme-primary border border-theme rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] font-mono text-sm"
            />
            <p className="text-xs text-theme-muted mt-1">
              Encrypted at rest with AES-256-GCM. Never displayed after saving.
            </p>
          </div>

          {/* Webhook secret */}
          <div>
            <label className="block text-sm font-medium text-theme-secondary mb-1">
              Webhook signing secret
            </label>
            <input
              type="password"
              name="webhookSecret"
              autoComplete="off"
              placeholder={
                data.secrets.hasWebhookSecret
                  ? "•••••••••••• (leave blank to keep)"
                  : "whsec_..."
              }
              className="w-full px-3 py-2 bg-theme-primary border border-theme rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] font-mono text-sm"
            />
            <p className="text-xs text-theme-muted mt-1">
              From Stripe Dashboard → Developers → Webhooks. Used to verify
              incoming events.
            </p>
          </div>

          {/* Enable toggle */}
          <label className="flex items-start gap-2 pt-2 border-t border-theme">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-theme bg-theme-tertiary text-[var(--color-accent)] focus:ring-[var(--color-accent)] cursor-pointer"
            />
            <div>
              <span className="text-sm font-medium">Enable integration</span>
              <p className="text-xs text-theme-secondary mt-0.5">
                When enabled, Stripe becomes available for subscription billing.
                Requires a saved secret key.
              </p>
            </div>
          </label>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={isSaving}
              className="px-4 py-2 btn-primary rounded-lg transition disabled:opacity-50 cursor-pointer"
            >
              {isSaving ? "Saving..." : "Save settings"}
            </button>

            {/* Submitted programmatically: a nested <form> is invalid HTML and
                the parser would fold its `intent` into the save form above. */}
            <button
              type="button"
              onClick={() =>
                verifyFetcher.submit({ intent: "verify" }, { method: "post" })
              }
              disabled={isVerifying || !data.secrets.hasSecretKey}
              title={
                data.secrets.hasSecretKey
                  ? "Test the saved secret key against the Stripe API"
                  : "Save a secret key first"
              }
              className="px-4 py-2 border border-theme rounded-lg transition hover:bg-theme-tertiary disabled:opacity-50 cursor-pointer"
            >
              {isVerifying ? "Testing..." : "Test connection"}
            </button>
          </div>
        </saveFetcher.Form>
      </div>

      {/* Last verification */}
      {data.lastSyncAt && (
        <div className="card p-4 mb-6">
          <div className="flex items-center gap-2 text-sm">
            <span className="text-theme-muted">Last connection test:</span>
            {data.lastSyncStatus === "success" ? (
              <span className="text-[var(--color-success)]">✓ Success</span>
            ) : (
              <span className="text-red-400">✗ Failed</span>
            )}
            <span className="text-theme-muted" suppressHydrationWarning>
              {new Date(data.lastSyncAt).toLocaleString()}
            </span>
          </div>
          {data.lastSyncError && (
            <p className="text-xs text-red-400 mt-1">{data.lastSyncError}</p>
          )}
        </div>
      )}

      {/* Activity log */}
      {data.logs.length > 0 && (
        <div className="card p-6 mb-6">
          <h3 className="text-lg font-semibold mb-4">Recent activity</h3>
          <div className="space-y-2">
            {data.logs.map((log) => (
              <div
                key={log.id}
                className="flex items-center gap-3 text-sm py-2 border-b border-theme last:border-b-0"
              >
                <span
                  className={
                    log.status === "success"
                      ? "text-[var(--color-success)]"
                      : "text-red-400"
                  }
                >
                  {log.status === "success" ? "✓" : "✗"}
                </span>
                <span className="font-mono text-xs text-theme-secondary">
                  {log.action}
                </span>
                {log.errorMessage && (
                  <span className="text-xs text-red-400 truncate">
                    {log.errorMessage}
                  </span>
                )}
                <span
                  className="ml-auto text-xs text-theme-muted shrink-0"
                  suppressHydrationWarning
                >
                  {new Date(log.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Danger zone */}
      {data.installed && (
        <div className="card p-6 border-red-500/30">
          <h3 className="text-lg font-semibold mb-2">Uninstall</h3>
          <p className="text-theme-secondary text-sm mb-4">
            Removes the Stripe integration and deletes its stored credentials and
            activity log. This cannot be undone.
          </p>
          <uninstallFetcher.Form
            method="post"
            onSubmit={(e) => {
              if (
                !confirm(
                  "Uninstall Stripe? Stored credentials will be permanently deleted.",
                )
              ) {
                e.preventDefault();
              }
            }}
          >
            <input type="hidden" name="intent" value="uninstall" />
            <button
              type="submit"
              className="px-4 py-2 rounded-lg border border-red-500/50 text-red-400 hover:bg-red-500/10 transition cursor-pointer"
            >
              Uninstall Stripe
            </button>
          </uninstallFetcher.Form>
        </div>
      )}
    </div>
  );
}
