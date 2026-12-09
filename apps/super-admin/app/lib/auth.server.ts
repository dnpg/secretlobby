// Side effect: switch every @secretlobby/auth session helper in this process
// to the super-admin cookie + SUPER_ADMIN_SESSION_SECRET. Every route module
// that touches the session imports this file (enforced by
// routes/__tests__/loaders-require-staff.test.ts), so the override is applied
// when the server build loads, before any request is handled.
import "./session-config.server";

import { destroySession, getSession, isStaff, type SessionData } from "@secretlobby/auth";
import { prisma } from "@secretlobby/db";
import { redirect, type MiddlewareFunction } from "react-router";

export type StaffSession = Awaited<ReturnType<typeof getSession>>["session"] &
  SessionData & { userId: string; staffRole: "OWNER" | "ADMIN" };

// One verification per request: the `_layout` middleware and each route's
// own loader/action guard share the same Request object, so the Staff
// lookup runs once.
const verifiedRequests = new WeakMap<Request, Promise<StaffSession>>();

async function verifyStaffSession(request: Request): Promise<StaffSession> {
  const { session } = await getSession(request);

  // Super-admin access requires a staff session. Account-level roles
  // (`currentAccountRole` OWNER/ADMIN, legacy `isAdmin`) are console
  // concepts and grant nothing here.
  if (!session.userId || !isStaff(session)) {
    throw redirect("/login");
  }

  // Re-verify against the Staff table on every request so a removed or
  // demoted staff member loses access immediately, not when the cookie
  // expires.
  const staff = await prisma.staff.findUnique({
    where: { userId: session.userId },
    select: { role: true },
  });
  if (!staff || (staff.role !== "OWNER" && staff.role !== "ADMIN")) {
    throw redirect("/login");
  }

  // Trust the database role over the (possibly stale) cookie value for the
  // rest of this request (e.g. isStaffOwner checks). Not persisted.
  session.staffRole = staff.role;

  return session as StaffSession;
}

// React Router does not run the parent `_layout` loader for a child route's
// action request, and single-fetch data requests (`/x.data?_routes=...`)
// can run a child loader without its parent loader, so every route must
// authorize its own loader AND action requests instead of relying on the
// layout loader. `_layout` additionally runs `requireStaffMiddleware`.
export function requireAdminSession(request: Request): Promise<StaffSession> {
  let pending = verifiedRequests.get(request);
  if (!pending) {
    pending = verifyStaffSession(request);
    verifiedRequests.set(request, pending);
  }
  return pending;
}

/**
 * Server middleware for the protected `_layout` route. Middleware runs for
 * every matched route on document AND data requests, regardless of which
 * loaders the `_routes` param selects, so this covers every child route
 * even if a loader forgets its own guard.
 */
export const requireStaffMiddleware: MiddlewareFunction<Response> = async (
  { request },
  next,
) => {
  await requireAdminSession(request);
  return next();
};

/** Clears the super-admin session cookie (logout). */
export function destroyAdminSession(request: Request, redirectTo: string) {
  return destroySession(request, redirectTo);
}
