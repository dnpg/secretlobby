import { useEffect, useState, useMemo } from "react";
import {
  Form,
  useLoaderData,
  useActionData,
  useNavigation,
  redirect,
} from "react-router";
import type { Route } from "./+types/_layout.lobby.invitations";
import type { ColumnDef } from "@tanstack/react-table";
import type { Prisma } from "@secretlobby/db";
import { cn } from "@secretlobby/ui";
import { toast } from "sonner";
import {
  DataTable,
  createDateColumn,
  createBadgeColumn,
  type FilterConfig,
  parsePositiveInt,
  parseEnumList,
} from "@secretlobby/data-table";

export function meta({ data }: Route.MetaArgs) {
  return [{ title: `${data?.lobby?.name || "Lobby"} Invitations - Admin` }];
}

const CLIENT_SIDE_LIMIT = 200;

export async function loader({ request, params }: Route.LoaderArgs) {
  const { getSession, requireUserAuth, getCsrfToken } = await import("@secretlobby/auth");
  const { prisma } = await import("@secretlobby/db");

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  if (!accountId) throw redirect("/login");

  const { lobbyId } = params;
  if (!lobbyId) throw redirect("/lobbies");

  const csrfToken = await getCsrfToken(request);

  const lobby = await prisma.lobby.findUnique({
    where: { id: lobbyId },
    select: {
      id: true,
      name: true,
      title: true,
      slug: true,
      accountId: true,
    },
  });
  if (!lobby || lobby.accountId !== accountId) throw redirect("/lobbies");

  const totalUnfiltered = await prisma.lobbyUser.count({ where: { lobbyId } });
  const isServerSide = totalUnfiltered > CLIENT_SIDE_LIMIT;

  const url = new URL(request.url);

  const search = (url.searchParams.get("search") || "").trim();
  const statusFilter = url.searchParams.get("status") || "";
  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 25, 100);
  const sortBy = url.searchParams.get("sortBy") || "";
  const sortOrder = url.searchParams.get("sortOrder") === "asc" ? "asc" : "desc";

  const where: Prisma.LobbyUserWhereInput = { lobbyId };
  if (search) {
    where.email = { contains: search.toLowerCase(), mode: "insensitive" };
  }
  if (statusFilter) {
    const statuses = parseEnumList(statusFilter, ["PENDING", "ACTIVE"] as const);
    if (statuses.length > 0) where.status = { in: statuses };
  }

  const orderByMap: Record<string, Prisma.LobbyUserOrderByWithRelationInput> = {
    email: { email: sortOrder },
    status: { status: sortOrder },
    createdAt: { createdAt: sortOrder },
    invitedAt: { invitedAt: sortOrder },
    lastSeenAt: { lastSeenAt: sortOrder },
    magicLinkSentAt: { magicLinkSentAt: sortOrder },
  };
  const orderBy = sortBy && orderByMap[sortBy]
    ? orderByMap[sortBy]
    : [{ status: "asc" as const }, { createdAt: "desc" as const }];

  const take = isServerSide ? limit : undefined;
  const skip = isServerSide ? (page - 1) * limit : undefined;

  const [lobbyUsers, totalFiltered] = await Promise.all([
    prisma.lobbyUser.findMany({
      where,
      orderBy,
      take,
      skip,
      select: {
        id: true,
        email: true,
        status: true,
        invitedAt: true,
        lastSeenAt: true,
        magicLinkSentAt: true,
        firstLoginAt: true,
        createdAt: true,
      },
    }),
    prisma.lobbyUser.count({ where }),
  ]);

  return {
    lobby,
    lobbyUsers,
    totalFiltered,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
    search,
    csrfToken,
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const { getSession, requireUserAuth } = await import("@secretlobby/auth");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { issueLobbyMagicLink } = await import("@secretlobby/auth/lobby-access");
  const { sendLobbyInvitationEmail } = await import("@secretlobby/email");
  const { prisma } = await import("@secretlobby/db");
  const {
    addLobbyInvitee,
    removeLobbyInvitee,
    parseEmailList,
  } = await import("~/models/mutations/lobby-access.server");
  const { createLogger, formatError } = await import("@secretlobby/logger/server");

  const logger = createLogger({ service: "console:lobby-invitations" });

  await csrfProtect(request);

  const { session } = await getSession(request);
  requireUserAuth(session);

  const accountId = session.currentAccountId;
  const userId = session.userId;
  if (!accountId || !userId) return { error: "Not authenticated" };

  const { lobbyId } = params;
  if (!lobbyId) return { error: "Lobby ID required" };

  const lobby = await prisma.lobby.findUnique({
    where: { id: lobbyId },
    select: { id: true, name: true, title: true, accountId: true, slug: true },
  });
  if (!lobby || lobby.accountId !== accountId) return { error: "Lobby not found" };

  const formData = await request.formData();
  const intent = formData.get("intent");

  const baseDomain = process.env.CORE_DOMAIN || "secretlobby.co";
  const protocol = process.env.NODE_ENV === "production" ? "https" : "http";
  const lobbyHost = `${lobby.slug}.${baseDomain}`;

  try {
    switch (intent) {
      case "add-invitees": {
        const raw = (formData.get("emails") as string) || "";
        const sendNow = formData.get("sendNow") === "on";
        const { valid, invalid } = parseEmailList(raw);
        if (valid.length === 0) {
          return { error: invalid.length > 0 ? "No valid emails found." : "Enter at least one email." };
        }

        let added = 0;
        let skipped = 0;
        let mailFailures = 0;
        for (const email of valid) {
          const r = await addLobbyInvitee(lobbyId, email, userId);
          if (!r.ok) continue;
          if (r.created) added++;
          else skipped++;
          if (sendNow) {
            try {
              const { token } = await issueLobbyMagicLink({
                lobbyId,
                email,
                invitedByUserId: userId,
              });
              const invitationUrl = `${protocol}://${lobbyHost}/auth/magic/${token}`;
              await sendLobbyInvitationEmail({
                to: email,
                lobbyName: lobby.title || lobby.name,
                invitationUrl,
                invitedByName: session.userName,
              });
            } catch (err) {
              mailFailures++;
              logger.error(
                { error: formatError(err), email, lobbyId },
                "Failed to send invitation email",
              );
            }
          }
        }

        const parts: string[] = [];
        if (added > 0) parts.push(`${added} added`);
        if (skipped > 0) parts.push(`${skipped} already on list`);
        if (invalid.length > 0) parts.push(`${invalid.length} skipped (invalid)`);
        if (sendNow && mailFailures > 0) parts.push(`${mailFailures} mail send failed`);
        return { success: parts.join(", ") || "Done" };
      }

      case "resend-invite": {
        const inviteeId = formData.get("inviteeId") as string;
        const invitee = await prisma.lobbyUser.findUnique({
          where: { id: inviteeId },
          select: { id: true, email: true, lobbyId: true, magicLinkSentAt: true },
        });
        if (!invitee || invitee.lobbyId !== lobbyId) {
          return { error: "Invitee not found" };
        }

        if (invitee.magicLinkSentAt) {
          const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000);
          if (invitee.magicLinkSentAt > fiveMinAgo) {
            return { error: "Invitation was sent recently. Please wait before resending." };
          }
        }

        const { token } = await issueLobbyMagicLink({
          lobbyId,
          email: invitee.email,
          invitedByUserId: userId,
        });
        const invitationUrl = `${protocol}://${lobbyHost}/auth/magic/${token}`;
        await sendLobbyInvitationEmail({
          to: invitee.email,
          lobbyName: lobby.title || lobby.name,
          invitationUrl,
          invitedByName: session.userName,
        });
        return { success: `Sent a fresh link to ${invitee.email}` };
      }

      case "revoke-invite": {
        const inviteeId = formData.get("inviteeId") as string;
        const { count } = await removeLobbyInvitee(inviteeId, lobbyId);
        if (count === 0) return { error: "Invitee not found" };
        return { success: "Invitee removed" };
      }

      default:
        return { error: "Invalid action" };
    }
  } catch (error) {
    logger.error({ error: formatError(error) }, "Lobby invitations action error");
    return { error: "Operation failed" };
  }
}

function ResendButton({
  invitee,
  csrfToken,
}: {
  invitee: { id: string; magicLinkSentAt: string | null };
  csrfToken: string;
}) {
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const cooldownEnd = invitee.magicLinkSentAt
    ? new Date(invitee.magicLinkSentAt).getTime() + 5 * 60 * 1000
    : 0;
  const now = Date.now();
  const onCooldown = cooldownEnd > now;
  const minutesLeft = onCooldown ? Math.ceil((cooldownEnd - now) / 60_000) : 0;

  return (
    <Form method="post" className="inline">
      <input type="hidden" name="_csrf" value={csrfToken} />
      <input type="hidden" name="intent" value="resend-invite" />
      <input type="hidden" name="inviteeId" value={invitee.id} />
      <button
        type="submit"
        disabled={isSubmitting || onCooldown}
        title={onCooldown ? `Can be resent in ${minutesLeft} minute${minutesLeft === 1 ? "" : "s"}` : "Resend invitation email"}
        className="px-3 py-1 text-xs btn-secondary rounded-lg transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      >
        Resend
      </button>
    </Form>
  );
}

function RevokeButton({ inviteeId, csrfToken }: { inviteeId: string; csrfToken: string }) {
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!isSubmitting) setConfirming(false);
  }, [isSubmitting]);

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="px-3 py-1 text-xs text-red-400 hover:text-red-300 border border-red-500/30 hover:border-red-500/50 rounded-lg transition cursor-pointer"
      >
        Revoke
      </button>
    );
  }

  return (
    <Form method="post" className="inline">
      <input type="hidden" name="_csrf" value={csrfToken} />
      <input type="hidden" name="intent" value="revoke-invite" />
      <input type="hidden" name="inviteeId" value={inviteeId} />
      <div className="inline-flex items-center gap-1">
        <button
          type="submit"
          disabled={isSubmitting}
          className="px-3 py-1 text-xs bg-red-500/20 text-red-400 border border-red-500/40 rounded-lg transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Confirm
        </button>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="px-2 py-1 text-xs text-theme-secondary hover:text-theme-primary rounded-lg transition cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </Form>
  );
}

interface InviteeRow {
  id: string;
  email: string;
  status: string;
  invitedAt: Date | string | null;
  lastSeenAt: Date | string | null;
  magicLinkSentAt: Date | string | null;
  firstLoginAt: Date | string | null;
  createdAt: Date | string;
}

const STATUS_COLORS: Record<string, string> = {
  ACTIVE: "bg-green-500/20 text-green-400",
  PENDING: "bg-yellow-500/20 text-yellow-400",
};

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PENDING: "Pending",
};

const statusFilterConfig: FilterConfig = {
  facetedFilters: [
    {
      columnId: "status",
      title: "Status",
      urlParam: "status",
      options: [
        { label: "Active", value: "ACTIVE" },
        { label: "Pending", value: "PENDING" },
      ],
    },
  ],
};

export default function LobbyInvitationsPage() {
  const { lobby, lobbyUsers, totalFiltered, page, limit, isServerSide, search, csrfToken } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  useEffect(() => {
    if (actionData?.success) toast.success(actionData.success);
    if (actionData?.error) toast.error(actionData.error);
  }, [actionData]);

  const columns = useMemo<ColumnDef<InviteeRow, any>[]>(
    () => [
      {
        accessorKey: "email",
        header: "Email",
        enableGlobalFilter: true,
        cell: ({ getValue }) => (
          <span className="font-mono text-xs">{getValue() as string}</span>
        ),
      },
      createBadgeColumn<InviteeRow>("status", "Status", {
        sortable: true,
        colorMap: STATUS_COLORS,
        variants: {
          ACTIVE: { label: "Active", className: STATUS_COLORS.ACTIVE },
          PENDING: { label: "Pending", className: STATUS_COLORS.PENDING },
        },
      }),
      createDateColumn<InviteeRow>("invitedAt", "Invited", { sortable: true }),
      createDateColumn<InviteeRow>("lastSeenAt", "Last Seen", { sortable: true }),
      {
        accessorKey: "magicLinkSentAt",
        header: "Magic Link Sent",
        cell: ({ getValue }) => {
          const val = getValue() as string | null;
          if (!val) return <span className="text-theme-muted text-xs">{"—"}</span>;
          return (
            <span className="text-xs text-theme-muted">
              {new Date(val).toLocaleString()}
            </span>
          );
        },
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => {
          const invitee = row.original;
          return (
            <div className="flex items-center justify-end gap-2">
              <ResendButton
                invitee={{
                  id: invitee.id,
                  magicLinkSentAt: invitee.magicLinkSentAt as string | null,
                }}
                csrfToken={csrfToken}
              />
              <RevokeButton inviteeId={invitee.id} csrfToken={csrfToken} />
            </div>
          );
        },
      },
    ],
    [csrfToken],
  );

  return (
    <div className="space-y-8">
      <section className="bg-theme-secondary rounded-xl p-6 border border-theme">
        <h2 className="text-lg font-semibold mb-2">Send Invitations</h2>
        <p className="text-sm text-theme-secondary mb-6">
          Invite people by email. They will receive a magic link to access
          your lobby.
        </p>

        <Form method="post" className="space-y-4">
          <input type="hidden" name="_csrf" value={csrfToken} />
          <input type="hidden" name="intent" value="add-invitees" />
          <div>
            <label className="block text-sm font-medium mb-2">
              Email addresses
            </label>
            <textarea
              name="emails"
              rows={3}
              placeholder={"sasha@band.com\nmiguel@band.com, alex@partner.io"}
              className="input w-full px-4 py-2 bg-theme-tertiary rounded-lg border border-theme focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] text-sm"
            />
            <p className="text-xs text-theme-muted mt-1">
              Comma, space, or newline separated.
            </p>
          </div>
          <label className="flex items-center gap-2 cursor-pointer text-sm">
            <input
              type="checkbox"
              name="sendNow"
              defaultChecked
              className="accent-[var(--color-accent)] cursor-pointer"
            />
            Send invitation email now
          </label>
          <button
            type="submit"
            disabled={isSubmitting}
            className={cn(
              "px-6 py-2 btn-primary rounded-lg transition disabled:opacity-40 disabled:cursor-not-allowed",
              isSubmitting ? "cursor-not-allowed" : "cursor-pointer",
            )}
          >
            {isSubmitting ? "Sending..." : "Send Invitations"}
          </button>
        </Form>
      </section>

      <section>
        <div className="mb-4">
          <h2 className="text-lg font-semibold">Invitations</h2>
          <p className="text-sm text-theme-secondary mt-1">
            All invited users for this lobby. Re-sending invalidates any
            previous magic link.
          </p>
        </div>

        <DataTable<InviteeRow, unknown>
          columns={columns}
          data={lobbyUsers as InviteeRow[]}
          isServerSide={isServerSide}
          totalItems={totalFiltered}
          currentPage={page}
          pageSize={limit}
          searchPlaceholder="Search by email..."
          filterConfig={statusFilterConfig}
          emptyMessage="No invitations yet -- add some above."
        />
      </section>
    </div>
  );
}
