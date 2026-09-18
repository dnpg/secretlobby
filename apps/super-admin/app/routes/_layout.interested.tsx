import { useMemo } from "react";
import { useLoaderData, Form, useActionData, useNavigation } from "react-router";
import type { Route } from "./+types/_layout.interested";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  createDateColumn,
  parsePositiveInt,
} from "@secretlobby/data-table";

export function meta() {
  return [{ title: "Interested People - Super Admin" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { getSession, requireAdminRole } = await import("@secretlobby/auth");
  const { getInterestedWithPagination, getInvitationStats } = await import(
    "~/models/invitations/queries.server"
  );

  const { session } = await getSession(request);
  requireAdminRole(session);

  const url = new URL(request.url);
  const FILTERS = ["all", "not-invited", "invited", "converted"] as const;
  const filterRaw = url.searchParams.get("filter") || "all";
  const filter = (FILTERS as readonly string[]).includes(filterRaw)
    ? (filterRaw as (typeof FILTERS)[number])
    : "all";
  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const pageSize = parsePositiveInt(url.searchParams.get("limit"), 50, 200);

  const [data, stats] = await Promise.all([
    getInterestedWithPagination({ filter, page, pageSize }),
    getInvitationStats(),
  ]);

  const { getCsrfToken } = await import("@secretlobby/auth");
  const csrfToken = await getCsrfToken(request);

  return {
    interested: data.interested,
    pagination: data.pagination,
    stats: stats.interested,
    filter,
    page,
    pageSize,
    csrfToken,
  };
}

export async function action({ request }: Route.ActionArgs) {
  const { getSession, requireAdminRole } = await import("@secretlobby/auth");
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { createInvitation } = await import("~/models/invitations/mutations.server");

  const { session } = await getSession(request);
  requireAdminRole(session);
  await csrfProtect(request);

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "send-invite") {
    const email = formData.get("email") as string;
    const interestedPersonId = formData.get("interestedPersonId") as string;

    try {
      const result = await createInvitation({
        email,
        sentBy: session.userId!,
        interestedPersonId,
      });
      return { success: `Invitation sent to ${email}`, inviteUrl: result.inviteUrl };
    } catch (error: any) {
      return { error: error.message || "Failed to send invitation" };
    }
  }

  if (intent === "resend-invite") {
    const invitationId = formData.get("invitationId") as string;
    if (!invitationId) return { error: "Missing invitation" };
    const { resendInvitation } = await import("~/models/invitations/mutations.server");
    try {
      await resendInvitation(invitationId, session.userId!);
      return { success: "New invitation sent" };
    } catch (error: any) {
      return { error: error.message || "Failed to resend invitation" };
    }
  }

  return { error: "Invalid action" };
}

type InterestedRow = Awaited<ReturnType<typeof loader>>["interested"][number];

export default function InterestedPage() {
  const { interested, pagination, stats, filter, page, pageSize, csrfToken } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const filters = [
    { value: "all", label: "All", count: stats.total },
    { value: "not-invited", label: "Not Invited", count: stats.notInvited },
    { value: "invited", label: "Invited", count: stats.total - stats.notInvited - stats.converted },
    { value: "converted", label: "Converted", count: stats.converted },
  ];

  const columns = useMemo(
    (): ColumnDef<InterestedRow, any>[] => [
      {
        accessorKey: "email",
        header: "Email",
        cell: (info) => (
          <span className="text-sm">{info.getValue() as string}</span>
        ),
      },
      {
        accessorKey: "name",
        header: "Name",
        cell: (info) => (
          <span className="text-sm text-theme-secondary">
            {(info.getValue() as string) || "-"}
          </span>
        ),
      },
      {
        accessorKey: "source",
        header: "Source",
        cell: (info) => (
          <span className="text-sm text-theme-secondary">
            {(info.getValue() as string) || "-"}
          </span>
        ),
      },
      createDateColumn<InterestedRow>("createdAt", "Signed Up", {
        sortable: false,
      }),
      {
        id: "status",
        header: "Status",
        cell: (info) => {
          const person = info.row.original;
          return (
            <StatusBadge
              inviteSentAt={person.inviteSentAt}
              convertedAt={person.convertedAt}
              invitationStatus={person.invitation?.status}
            />
          );
        },
        enableSorting: false,
      },
      {
        id: "actions",
        header: "Actions",
        cell: (info) => {
          const person = info.row.original;
          return <ActionCell person={person} isSubmitting={isSubmitting} csrfToken={csrfToken} />;
        },
        enableSorting: false,
      },
    ],
    [isSubmitting, csrfToken],
  );

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold mb-2">Interested People</h2>
            <p className="text-theme-secondary text-sm">
              People who signed up for early access on the marketing site
            </p>
          </div>
        </div>

        {actionData?.success && (
          <div className="bg-green-900/30 border border-green-700 text-green-400 px-4 py-3 rounded-lg">
            {actionData.success}
          </div>
        )}
        {actionData?.error && (
          <div className="bg-red-900/30 border border-red-700 text-red-400 px-4 py-3 rounded-lg">
            {actionData.error}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <StatCard title="Total Signups" value={stats.total} />
          <StatCard title="Not Invited" value={stats.notInvited} variant="warning" />
          <StatCard title="Invited" value={stats.total - stats.notInvited - stats.converted} />
          <StatCard title="Converted" value={stats.converted} variant="success" />
        </div>

        <div>
          <div className="flex gap-2 mb-4">
            {filters.map((f) => (
              <a
                key={f.value}
                href={`?filter=${f.value}`}
                className={`px-3 py-1.5 text-sm font-medium rounded transition cursor-pointer ${
                  filter === f.value
                    ? "bg-(--color-brand-red) text-white"
                    : "bg-theme-tertiary text-theme-primary hover:bg-theme-secondary"
                }`}
              >
                {f.label} ({f.count})
              </a>
            ))}
          </div>

          <DataTable
            columns={columns}
            data={interested}
            isServerSide={true}
            totalItems={pagination.total}
            pageCount={pagination.totalPages}
            currentPage={page}
            pageSize={pageSize}
            enableSearch={false}
            emptyMessage="No interested people found"
          />
        </div>
      </div>
    </div>
  );
}

function ActionCell({
  person,
  isSubmitting,
  csrfToken,
}: {
  person: InterestedRow;
  isSubmitting: boolean;
  csrfToken: string;
}) {
  if (!person.inviteSentAt && !person.convertedAt) {
    return (
      <Form method="post" className="inline">
        <input type="hidden" name="intent" value="send-invite" />
        <input type="hidden" name="email" value={person.email} />
        <input type="hidden" name="interestedPersonId" value={person.id} />
        <input type="hidden" name="_csrf" value={csrfToken} />
        <button
          type="submit"
          disabled={isSubmitting}
          className="text-sm font-medium text-(--color-brand-red) hover:bg-(--color-brand-red) hover:text-white rounded px-2 py-1 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Send Invite
        </button>
      </Form>
    );
  }

  if (person.inviteSentAt && !person.convertedAt && person.invitation) {
    return (
      <span className="inline-flex items-center gap-2">
        <span className="text-sm text-theme-muted">Invited</span>
        {person.invitation.status === "PENDING" && (
          <Form method="post" className="inline">
            <input type="hidden" name="intent" value="resend-invite" />
            <input type="hidden" name="invitationId" value={person.invitation.id} />
            <input type="hidden" name="_csrf" value={csrfToken} />
            <button
              type="submit"
              disabled={isSubmitting}
              className="text-sm font-medium text-(--color-brand-red) hover:bg-(--color-brand-red) hover:text-white rounded px-2 py-1 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Send new invite
            </button>
          </Form>
        )}
      </span>
    );
  }

  if (person.convertedAt) {
    return <span className="text-sm text-green-400">Converted</span>;
  }

  return null;
}

function StatCard({
  title,
  value,
  variant = "default",
}: {
  title: string;
  value: number;
  variant?: "default" | "warning" | "success";
}) {
  const colors = {
    default: "bg-theme-card border-theme",
    warning: "bg-yellow-900/20 border-yellow-700",
    success: "bg-green-900/20 border-green-700",
  };

  return (
    <div className={`rounded-xl p-6 border ${colors[variant]}`}>
      <h3 className="text-theme-secondary text-sm font-medium uppercase tracking-wider">{title}</h3>
      <p className="text-4xl font-bold mt-2">{value.toLocaleString()}</p>
    </div>
  );
}

function StatusBadge({
  inviteSentAt,
  convertedAt,
  invitationStatus,
}: {
  inviteSentAt: Date | null;
  convertedAt: Date | null;
  invitationStatus?: string;
}) {
  if (convertedAt) {
    return (
      <span className="px-2 py-1 text-xs font-medium rounded bg-emerald-100 text-emerald-800 border border-emerald-300 dark:bg-green-900/30 dark:text-green-400 dark:border-green-800">
        Converted
      </span>
    );
  }

  if (inviteSentAt) {
    const statusColors: Record<string, string> = {
      PENDING: "bg-yellow-900/30 text-yellow-400 border-yellow-800",
      EXPIRED: "bg-theme-tertiary text-theme-primary border-theme",
      REVOKED: "bg-theme-tertiary text-theme-primary border-theme",
    };

    return (
      <span className={`px-2 py-1 text-xs font-medium rounded border ${statusColors[invitationStatus || "PENDING"] || statusColors.PENDING}`}>
        {invitationStatus || "Invited"}
      </span>
    );
  }

  return (
    <span className="px-2 py-1 text-xs font-medium rounded bg-theme-tertiary text-theme-primary border border-theme">
      Not Invited
    </span>
  );
}
