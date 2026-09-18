import { getSession, requireUserAuth, isAdmin } from "@secretlobby/auth";
import { redirect } from "react-router";

// React Router does not run the parent `_layout` loader for a child route's
// action request, so every route must authorize its own loader AND action
// requests instead of relying on the layout guard to protect them.
export async function requireAdminSession(request: Request) {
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
