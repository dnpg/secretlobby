import { Link, useFetcher } from "react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { requireAdminSession } from "~/lib/auth.server";
import type { Route } from "./+types/_layout.integrations";
import {
  getAllIntegrations,
  upsertIntegration,
} from "~/models/integrations/integration.server";

export function meta() {
  return [{ title: "Integrations - Super Admin" }];
}

// Catalog of integrations the platform knows how to configure. Adding a new
// provider here (plus its config route) is all it takes to surface a card.
type CatalogEntry = {
  handle: string;
  name: string;
  description: string;
  logo: string;
  href: string;
  category: "Payments";
  available: boolean;
};

const CATALOG: CatalogEntry[] = [
  {
    handle: "stripe",
    name: "Stripe",
    description:
      "Accept credit cards, Apple Pay and Google Pay. Powers subscription billing for accounts.",
    logo: "/integration-stripe.svg",
    href: "/integrations/stripe",
    category: "Payments",
    available: true,
  },
];

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const { getCsrfToken } = await import("@secretlobby/auth");

  const installed = await getAllIntegrations();
  const installedMap = Object.fromEntries(
    installed.map((i) => [
      i.handle,
      { enabled: i.enabled, status: i.status },
    ]),
  );
  const csrfToken = await getCsrfToken(request);
  return { installedMap, csrfToken };
}

export async function action({ request }: Route.ActionArgs) {
  const session = await requireAdminSession(request);
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  await csrfProtect(request);

  const formData = await request.formData();
  const intent = formData.get("intent");
  const handle = formData.get("handle") as string | null;

  if (intent === "install" && handle) {
    const entry = CATALOG.find((c) => c.handle === handle);
    if (!entry) {
      return { success: false, message: "Unknown integration" };
    }
    // Install in a not-yet-configured state — the provider's config route is
    // where credentials get entered and the integration is enabled.
    await upsertIntegration({
      handle: entry.handle,
      name: entry.name,
      provider: entry.handle,
      enabled: false,
      status: "pending_setup",
      userId: session.userId,
      logAction: "installed",
      logDetails: { description: `${entry.name} installed` },
    });
    return { success: true, message: `${entry.name} installed` };
  }

  return { success: false, message: "Unknown action" };
}

function StatusBadge({
  installed,
}: {
  installed?: { enabled: boolean; status: string };
}) {
  if (!installed) {
    return (
      <span className="px-2 py-0.5 text-xs rounded-full bg-theme-tertiary text-theme-muted">
        Not installed
      </span>
    );
  }
  if (installed.status === "error") {
    return (
      <span className="px-2 py-0.5 text-xs rounded-full bg-red-500/20 text-red-400">
        Error
      </span>
    );
  }
  if (installed.enabled && installed.status === "active") {
    return (
      <span className="px-2 py-0.5 text-xs rounded-full bg-green-500/20 text-[var(--color-success)]">
        Active
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 text-xs rounded-full bg-yellow-500/20 text-yellow-400">
      Needs setup
    </span>
  );
}

export default function IntegrationsPage({ loaderData }: Route.ComponentProps) {
  const { installedMap, csrfToken } = loaderData;
  const fetcher = useFetcher<typeof action>();
  const isSubmitting = fetcher.state === "submitting";

  useEffect(() => {
    if (fetcher.data?.success && fetcher.data.message) {
      toast.success(fetcher.data.message);
    } else if (fetcher.data && !fetcher.data.success && fetcher.data.message) {
      toast.error(fetcher.data.message);
    }
  }, [fetcher.data]);

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="mb-8">
        <h2 className="text-2xl font-bold mb-1">Integrations</h2>
        <p className="text-theme-secondary text-sm">
          Connect external services such as payment gateways. Credentials are
          encrypted at rest.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {CATALOG.map((entry) => {
          const installed = installedMap[entry.handle];
          const isInstalled = !!installed;

          return (
            <div key={entry.handle} className="card p-5 flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-lg bg-theme-tertiary flex items-center justify-center shrink-0">
                  <img
                    src={entry.logo}
                    alt={entry.name}
                    className="h-5 w-auto object-contain"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold">{entry.name}</span>
                    <StatusBadge installed={installed} />
                  </div>
                  <span className="text-xs text-theme-muted">
                    {entry.category}
                  </span>
                </div>
              </div>

              <p className="text-sm text-theme-secondary flex-1">
                {entry.description}
              </p>

              <div className="pt-1">
                {!entry.available ? (
                  <button
                    type="button"
                    disabled
                    className="px-4 py-2 rounded-lg text-sm bg-theme-tertiary text-theme-muted cursor-not-allowed"
                  >
                    Coming soon
                  </button>
                ) : isInstalled ? (
                  <Link
                    to={entry.href}
                    className="inline-block px-4 py-2 btn-primary rounded-lg text-sm transition cursor-pointer"
                  >
                    Configure
                  </Link>
                ) : (
                  <fetcher.Form method="post">
                    <input type="hidden" name="intent" value="install" />
                    <input type="hidden" name="handle" value={entry.handle} />
                    <input type="hidden" name="_csrf" value={csrfToken} />
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="px-4 py-2 btn-primary rounded-lg text-sm transition disabled:opacity-50 cursor-pointer"
                    >
                      {isSubmitting ? "Installing…" : "Install"}
                    </button>
                  </fetcher.Form>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
