import { useEffect, useState } from "react";
import {
  Form,
  useLoaderData,
  useActionData,
  useNavigation,
  redirect,
} from "react-router";
import type { Route } from "./+types/_layout.lobby.domains";
import { cn } from "@secretlobby/ui";
import { toast } from "sonner";

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Domains - Console` }];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getSession, requireUserAuth, getCsrfToken } = await import("@secretlobby/auth");
  const { getLobbyById } = await import("~/models/queries/lobby.server");
  const { prisma } = await import("@secretlobby/db");

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  if (!accountId) throw redirect("/login");

  const { lobbyId } = params;
  if (!lobbyId) throw redirect("/lobbies");

  const lobby = await getLobbyById(lobbyId);
  if (!lobby || lobby.accountId !== accountId) throw redirect("/lobbies");

  const csrfToken = await getCsrfToken(request);

  const domains = await prisma.domain.findMany({
    where: { accountId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      domain: true,
      status: true,
      verificationToken: true,
      verifiedAt: true,
      lobbyId: true,
      createdAt: true,
    },
  });

  // Domain.lobbyId === null means "the account's default lobby", so an
  // unassigned domain must only show up on that lobby's page — listing it
  // everywhere claims it points at each lobby and lets any of them delete it.
  const lobbyDomains = domains.filter(
    (d) => d.lobbyId === lobbyId || (!d.lobbyId && lobby.isDefault),
  );
  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";

  return {
    lobby: { id: lobby.id, name: lobby.name, slug: lobby.slug },
    lobbyDomains,
    baseDomain,
    csrfToken,
  };
}

/**
 * The "Name / Host" value for the CNAME record, relative to the DNS zone:
 * "@" for an apex domain, otherwise the labels before the registrable domain.
 * (Multi-label public suffixes like .co.uk are not resolved here.)
 */
function dnsHostFor(domain: string): string {
  const labels = domain.split(".");
  return labels.length <= 2 ? "@" : labels.slice(0, -2).join(".");
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]{2,}$/;

export async function action({ request, params }: Route.ActionArgs) {
  const { getSession, requireUserAuth } = await import("@secretlobby/auth");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { getLobbyById } = await import("~/models/queries/lobby.server");
  const { prisma, checkSubdomainAvailable } = await import("@secretlobby/db");

  await csrfProtect(request);

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  if (!accountId) return { error: "Not authenticated" };

  const { lobbyId } = params;
  if (!lobbyId) return { error: "Lobby ID required" };

  const lobby = await getLobbyById(lobbyId);
  if (!lobby || lobby.accountId !== accountId) return { error: "Lobby not found" };

  // Mirrors the loader's filter: this page may only act on domains it lists.
  const belongsToLobby = (d: { lobbyId: string | null }) =>
    d.lobbyId === lobbyId || (!d.lobbyId && lobby.isDefault);

  const formData = await request.formData();
  const intent = formData.get("intent");

  switch (intent) {
    case "update-slug": {
      const newSlug = ((formData.get("slug") as string) || "").trim().toLowerCase();

      if (newSlug.length < 2) {
        return { error: "Handle must be at least 2 characters" };
      }
      if (newSlug === lobby.slug) {
        return { success: "No changes made" };
      }

      const available = await checkSubdomainAvailable(newSlug, { lobbyId });
      if (!available.ok) {
        return { error: available.error };
      }

      await prisma.lobby.update({
        where: { id: lobbyId },
        data: { slug: newSlug },
      });

      return { success: "Subdomain updated successfully" };
    }

    case "add-domain": {
      const domain = ((formData.get("domain") as string) || "").trim().toLowerCase();

      if (!domain || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(domain)) {
        return { error: "Please enter a valid domain name" };
      }

      const existing = await prisma.domain.findUnique({ where: { domain } });
      if (existing) {
        return { error: "This domain is already registered in our system" };
      }

      await prisma.domain.create({
        data: {
          domain,
          accountId,
          lobbyId,
          status: "PENDING",
        },
      });

      return { success: "Domain added. Configure the DNS records below to activate it." };
    }

    case "remove-domain": {
      const domainId = formData.get("domainId") as string;
      if (!domainId) return { error: "Domain ID required" };

      const domain = await prisma.domain.findUnique({ where: { id: domainId } });
      if (!domain || domain.accountId !== accountId || !belongsToLobby(domain)) {
        return { error: "Domain not found" };
      }

      await prisma.domain.delete({ where: { id: domainId } });
      return { success: "Domain removed" };
    }

    case "verify-domain": {
      const domainId = formData.get("domainId") as string;
      if (!domainId) return { error: "Domain ID required" };

      const domain = await prisma.domain.findUnique({ where: { id: domainId } });
      if (!domain || domain.accountId !== accountId || !belongsToLobby(domain)) {
        return { error: "Domain not found" };
      }

      // TODO: implement actual DNS verification (CNAME lookup)
      // For now, mark as a manual check reminder
      return { info: "DNS verification is checked automatically. Please allow up to 24 hours for propagation." };
    }

    default:
      return { error: "Invalid action" };
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy");
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={cn(
        "inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-lg transition cursor-pointer",
        copied ? "bg-green-500/20 text-green-400" : "btn-secondary"
      )}
    >
      {copied ? (
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
        </svg>
      ) : (
        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M15.666 3.888A2.25 2.25 0 0013.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 01-.75.75H9.75a.75.75 0 01-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 01-2.25 2.25H6.75A2.25 2.25 0 014.5 19.5V6.257c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 011.927-.184" />
        </svg>
      )}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export default function LobbyDomainsPage() {
  const { lobby, lobbyDomains, baseDomain, csrfToken } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const [isEditingSlug, setIsEditingSlug] = useState(false);
  const [slugValue, setSlugValue] = useState(lobby.slug);
  const [showAddDomain, setShowAddDomain] = useState(false);
  const [domainValue, setDomainValue] = useState("");
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const fullSubdomain = `${lobby.slug}.${baseDomain}`;
  const previewSubdomain = `${slugValue}.${baseDomain}`;

  const slugError =
    slugValue.length > 0 && slugValue.length < 2
      ? "Must be at least 2 characters"
      : slugValue.length >= 2 && !SLUG_REGEX.test(slugValue)
        ? "Lowercase letters, numbers, and hyphens only"
        : null;

  useEffect(() => {
    if (actionData && "success" in actionData) {
      toast.success(actionData.success);
      setIsEditingSlug(false);
      setShowAddDomain(false);
      setDomainValue("");
      setConfirmRemove(null);
    }
    if (actionData && "error" in actionData) toast.error(actionData.error);
    if (actionData && "info" in actionData) toast.info(actionData.info);
  }, [actionData]);

  useEffect(() => {
    setSlugValue(lobby.slug);
  }, [lobby.slug]);

  const cnameTarget = `lobby.${baseDomain}`;

  return (
    <div className="space-y-8">
      {/* Subdomain Section */}
      <section className="bg-theme-secondary rounded-xl p-6 border border-theme">
        <h2 className="text-lg font-semibold mb-1">Subdomain</h2>
        <p className="text-sm text-theme-secondary mb-6">
          Your lobby's default address. The handle is the unique part you can customize.
        </p>

        {isEditingSlug ? (
          <Form method="post" className="space-y-4">
            <input type="hidden" name="_csrf" value={csrfToken} />
            <input type="hidden" name="intent" value="update-slug" />

            <div>
              <label className="block text-sm font-medium mb-2">Handle</label>
              <div className="flex items-center max-w-lg">
                <input
                  type="text"
                  name="slug"
                  value={slugValue}
                  onChange={(e) =>
                    setSlugValue(
                      e.target.value
                        .toLowerCase()
                        .replace(/\s/g, "-")
                        .replace(/[^a-z0-9-]/g, "")
                    )
                  }
                  className="input flex-1 px-4 py-2.5 bg-theme-tertiary rounded-l-lg border border-r-0 border-theme focus:outline-none focus:ring-2 focus:ring-(--color-brand-red) font-mono text-sm"
                  autoFocus
                />
                <span className="px-4 py-2.5 bg-theme-tertiary/50 border border-theme rounded-r-lg text-sm font-mono text-theme-muted select-none">
                  .{baseDomain}
                </span>
              </div>
              {slugError && (
                <p className="text-xs text-red-500 mt-1.5">{slugError}</p>
              )}
            </div>

            {slugValue !== lobby.slug && !slugError && slugValue.length >= 2 && (
              <div className="p-3 bg-theme-tertiary rounded-lg border border-theme">
                <p className="text-xs text-theme-muted mb-1">New address</p>
                <code className="text-sm font-mono">https://{previewSubdomain}</code>
              </div>
            )}

            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={isSubmitting || !!slugError || slugValue.length < 2 || slugValue === lobby.slug}
                className="px-5 py-2 btn-primary rounded-lg transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {isSubmitting ? "Checking & saving..." : "Update"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsEditingSlug(false);
                  setSlugValue(lobby.slug);
                }}
                className="px-5 py-2 btn-secondary rounded-lg transition cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </Form>
        ) : (
          <div className="flex items-center gap-3">
            <div className="flex items-center p-3 bg-theme-tertiary rounded-lg border border-theme flex-1 min-w-0">
              <code className="text-sm font-mono break-all">
                <span className="text-theme-primary font-semibold">{lobby.slug}</span>
                <span className="text-theme-muted">.{baseDomain}</span>
              </code>
            </div>
            <CopyButton text={`https://${fullSubdomain}`} />
            <button
              type="button"
              onClick={() => setIsEditingSlug(true)}
              className="px-4 py-2 text-sm font-medium btn-secondary rounded-lg transition cursor-pointer whitespace-nowrap"
            >
              Edit
            </button>
          </div>
        )}
      </section>

      {/* Custom Domain Section */}
      <section className="bg-theme-secondary rounded-xl p-6 border border-theme">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-lg font-semibold">Custom Domain</h2>
          {!showAddDomain && (
            <button
              type="button"
              onClick={() => setShowAddDomain(true)}
              className="px-4 py-1.5 text-sm font-medium btn-primary rounded-lg transition cursor-pointer"
            >
              Add Domain
            </button>
          )}
        </div>
        <p className="text-sm text-theme-secondary mb-6">
          Point your own domain to this lobby. Visitors will see your domain in the address bar.
        </p>

        {showAddDomain && (
          <Form method="post" className="mb-6 p-4 bg-theme-tertiary rounded-lg border border-theme space-y-4">
            <input type="hidden" name="_csrf" value={csrfToken} />
            <input type="hidden" name="intent" value="add-domain" />

            <div>
              <label className="block text-sm font-medium mb-2">Domain name</label>
              <input
                type="text"
                name="domain"
                value={domainValue}
                onChange={(e) => setDomainValue(e.target.value.toLowerCase().trim())}
                placeholder="music.yourdomain.com"
                className="input w-full max-w-md px-4 py-2.5 bg-theme-secondary rounded-lg border border-theme focus:outline-none focus:ring-2 focus:ring-(--color-brand-red) font-mono text-sm"
                autoFocus
              />
              <p className="text-xs text-theme-muted mt-1.5">
                Enter the full domain (e.g., music.yourdomain.com or lobby.yourdomain.com)
              </p>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={isSubmitting || !domainValue}
                className="px-5 py-2 btn-primary rounded-lg transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                {isSubmitting ? "Adding..." : "Add Domain"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddDomain(false);
                  setDomainValue("");
                }}
                className="px-5 py-2 btn-secondary rounded-lg transition cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </Form>
        )}

        {lobbyDomains.length > 0 ? (
          <div className="space-y-4">
            {lobbyDomains.map((domain) => (
              <div key={domain.id} className="p-4 bg-theme-tertiary rounded-lg border border-theme">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <code className="text-sm font-mono font-medium">{domain.domain}</code>
                    <span
                      className={cn(
                        "px-2 py-0.5 text-xs rounded-full",
                        domain.status === "VERIFIED"
                          ? "bg-green-500/20 text-green-400"
                          : domain.status === "PENDING"
                            ? "bg-yellow-500/20 text-yellow-400"
                            : "bg-red-500/20 text-red-400"
                      )}
                    >
                      {domain.status}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {domain.status === "PENDING" && (
                      <Form method="post">
                        <input type="hidden" name="_csrf" value={csrfToken} />
                        <input type="hidden" name="intent" value="verify-domain" />
                        <input type="hidden" name="domainId" value={domain.id} />
                        <button
                          type="submit"
                          disabled={isSubmitting}
                          className="px-3 py-1 text-xs font-medium btn-secondary rounded-lg transition cursor-pointer"
                        >
                          Check DNS
                        </button>
                      </Form>
                    )}

                    {confirmRemove === domain.id ? (
                      <div className="flex items-center gap-2">
                        <Form method="post">
                          <input type="hidden" name="_csrf" value={csrfToken} />
                          <input type="hidden" name="intent" value="remove-domain" />
                          <input type="hidden" name="domainId" value={domain.id} />
                          <button
                            type="submit"
                            disabled={isSubmitting}
                            className="px-3 py-1 text-xs font-medium bg-red-500/20 text-red-400 rounded-lg transition cursor-pointer hover:bg-red-500/30"
                          >
                            Confirm Remove
                          </button>
                        </Form>
                        <button
                          type="button"
                          onClick={() => setConfirmRemove(null)}
                          className="px-3 py-1 text-xs font-medium btn-secondary rounded-lg transition cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRemove(domain.id)}
                        className="px-3 py-1 text-xs font-medium text-red-400 hover:bg-red-500/10 rounded-lg transition cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                {domain.status !== "VERIFIED" && (
                  <div className="mt-3 p-3 bg-theme-secondary rounded-lg border border-theme">
                    <p className="text-sm font-medium mb-2">DNS Configuration</p>
                    <p className="text-xs text-theme-secondary mb-3">
                      Add the following CNAME record in your domain's DNS settings. Changes can take up to 24 hours to propagate.
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-theme">
                            <th className="text-left py-2 pr-4 text-theme-muted font-medium">Type</th>
                            <th className="text-left py-2 pr-4 text-theme-muted font-medium">Name / Host</th>
                            <th className="text-left py-2 pr-4 text-theme-muted font-medium">Value / Target</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="py-2 pr-4 font-mono">CNAME</td>
                            <td className="py-2 pr-4">
                              <div className="flex items-center gap-2">
                                <code className="font-mono">{dnsHostFor(domain.domain)}</code>
                                <CopyButton text={dnsHostFor(domain.domain)} />
                              </div>
                            </td>
                            <td className="py-2 pr-4">
                              <div className="flex items-center gap-2">
                                <code className="font-mono">{cnameTarget}</code>
                                <CopyButton text={cnameTarget} />
                              </div>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>

                    <div className="mt-3 p-2.5 bg-yellow-500/10 rounded-lg border border-yellow-500/20">
                      <p className="text-xs text-yellow-400">
                        <strong>How it works:</strong> Create a CNAME record pointing{" "}
                        <code className="font-mono">{domain.domain}</code> to{" "}
                        <code className="font-mono">{cnameTarget}</code>.
                        Once the DNS record propagates, we'll automatically verify and activate your domain with SSL.
                      </p>
                    </div>
                  </div>
                )}

                {domain.status === "VERIFIED" && (
                  <div className="mt-2 flex items-center gap-2 text-xs text-green-400">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z" />
                    </svg>
                    <span>
                      Domain verified and active
                      {domain.verifiedAt && ` since ${new Date(domain.verifiedAt).toLocaleDateString()}`}
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : !showAddDomain ? (
          <div className="p-8 text-center bg-theme-tertiary rounded-lg border border-dashed border-theme">
            <svg className="w-10 h-10 mx-auto mb-3 text-theme-muted" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 008.716-6.747M12 21a9.004 9.004 0 01-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 017.843 4.582M12 3a8.997 8.997 0 00-7.843 4.582m15.686 0A11.953 11.953 0 0112 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0121 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0112 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 013 12c0-1.605.42-3.113 1.157-4.418" />
            </svg>
            <p className="text-sm text-theme-muted">No custom domains configured yet.</p>
          </div>
        ) : null}
      </section>
    </div>
  );
}
