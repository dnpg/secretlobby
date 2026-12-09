import { useMemo } from "react";
import { useLoaderData, Link } from "react-router";
import type { Route } from "./+types/_layout.users._index";
import { requireAdminSession } from "~/lib/auth.server";
import { prisma } from "@secretlobby/db";
import type { ColumnDef } from "@tanstack/react-table";
import {
  DataTable,
  createSortableHeader,
  createDateColumn,
  parsePositiveInt,
} from "@secretlobby/data-table";

const CLIENT_SIDE_LIMIT = 200;

export function meta() {
  return [{ title: "Users - Super Admin" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdminSession(request);
  const url = new URL(request.url);

  const totalUnfiltered = await prisma.user.count();
  const isServerSide = totalUnfiltered > CLIENT_SIDE_LIMIT;

  const page = parsePositiveInt(url.searchParams.get("page"), 1);
  const limit = parsePositiveInt(url.searchParams.get("limit"), 25, 100);
  const search = url.searchParams.get("search") || "";
  const sortBy = url.searchParams.get("sortBy") || "createdAt";
  const sortOrder = url.searchParams.get("sortOrder") || "desc";
  const verifiedFilter = url.searchParams.get("verified") || "";

  const where: any = { AND: [] as any[] };

  if (search) {
    where.AND.push({
      OR: [
        { email: { contains: search, mode: "insensitive" } },
        { name: { contains: search, mode: "insensitive" } },
      ],
    });
  }

  if (verifiedFilter === "yes") {
    where.AND.push({ emailVerified: true });
  } else if (verifiedFilter === "no") {
    where.AND.push({ emailVerified: false });
  }

  if (where.AND.length === 0) delete where.AND;

  const orderBy: any = {};
  const sortableFields = ["email", "name", "createdAt", "lastLoginAt"];
  if (sortableFields.includes(sortBy)) {
    orderBy[sortBy] = sortOrder === "asc" ? "asc" : "desc";
  } else {
    orderBy.createdAt = "desc";
  }

  const select = {
    id: true,
    email: true,
    name: true,
    emailVerified: true,
    lastLoginAt: true,
    createdAt: true,
  };

  const [users, filteredCount] = await Promise.all([
    prisma.user.findMany({
      where: where.AND ? where : undefined,
      orderBy,
      ...(isServerSide ? { take: limit, skip: (page - 1) * limit } : {}),
      select,
    }),
    prisma.user.count({ where: where.AND ? where : undefined }),
  ]);

  return {
    users,
    totalCount: filteredCount,
    totalUnfiltered,
    page,
    limit,
    isServerSide,
  };
}

type UserRow = Awaited<ReturnType<typeof loader>>["users"][number];

export default function UsersIndex() {
  const { users, totalCount, totalUnfiltered, page, limit, isServerSide } =
    useLoaderData<typeof loader>();

  const columns = useMemo(
    (): ColumnDef<UserRow, any>[] => [
      {
        accessorKey: "email",
        header: createSortableHeader<UserRow>("Email"),
        cell: (info) => (
          <span className="font-medium text-theme-primary">
            {info.getValue() as string}
          </span>
        ),
      },
      {
        accessorKey: "name",
        header: createSortableHeader<UserRow>("Name"),
        cell: (info) => (
          <span className="text-theme-secondary">
            {(info.getValue() as string) || "—"}
          </span>
        ),
      },
      {
        // Returns the same tokens as the faceted filter options so client-side
        // filtering matches on the cell value.
        accessorFn: (row) => (row.emailVerified ? "yes" : "no"),
        id: "verified",
        header: "Verified",
        cell: (info) =>
          info.getValue() === "yes" ? (
            <span className="text-green-500">Yes</span>
          ) : (
            <span className="text-theme-muted">No</span>
          ),
        enableSorting: false,
      },
      createDateColumn<UserRow>("lastLoginAt", "Last Login", {
        format: (d) => d.toISOString().slice(0, 10),
      }),
      createDateColumn<UserRow>("createdAt", "Created"),
      {
        id: "actions",
        header: "Actions",
        cell: (info) => (
          <Link
            to={`/users/${info.row.original.id}`}
            className="text-sm text-(--color-brand-red) hover:text-(--color-brand-red-hover) transition cursor-pointer"
          >
            Edit
          </Link>
        ),
        enableSorting: false,
      },
    ],
    [],
  );

  const filterConfig = {
    facetedFilters: [
      {
        columnId: "verified",
        title: "Verified",
        urlParam: "verified",
        options: [
          { value: "yes", label: "Verified" },
          { value: "no", label: "Not Verified" },
        ],
      },
    ],
  };

  return (
    <>
      <DataTable
        columns={columns}
        data={users}
        isServerSide={isServerSide}
        totalItems={totalCount}
        pageCount={Math.ceil(totalCount / limit)}
        currentPage={page}
        pageSize={limit}
        searchPlaceholder="Search users..."
        filterConfig={filterConfig}
        toolbarActions={
          <Link
            to="/users/new"
            className="px-4 py-2 text-sm font-medium btn-primary rounded-lg transition cursor-pointer"
          >
            New User
          </Link>
        }
      />
    </>
  );
}
