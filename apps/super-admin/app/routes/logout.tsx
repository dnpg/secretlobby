import type { Route } from "./+types/logout";
// Imported from ~/lib/auth.server so the super-admin session cookie config
// is applied (see app/lib/session-config.server.ts).
import { destroyAdminSession } from "~/lib/auth.server";

export async function action({ request }: Route.ActionArgs) {
  return destroyAdminSession(request, "/login");
}

export async function loader({ request }: Route.LoaderArgs) {
  return destroyAdminSession(request, "/login");
}
