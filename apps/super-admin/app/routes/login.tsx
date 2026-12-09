import { Form, redirect, useActionData, useLoaderData, useNavigation } from "react-router";
import type { Route } from "./+types/login";
import { createSessionResponse, authenticateWithPassword, isGoogleConfigured } from "@secretlobby/auth";
import { requireAdminSession } from "~/lib/auth.server";

export function meta() {
  return [{ title: "Super Admin - Login" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const { getCsrfToken } = await import("@secretlobby/auth");

  // Already signed in with a DB-verified staff session -> go to dashboard.
  // (Uses the same check as the protected routes so a stale/revoked staff
  // cookie can't bounce between "/" and "/login".)
  const alreadyStaff = await requireAdminSession(request).then(
    () => true,
    () => false,
  );
  if (alreadyStaff) {
    throw redirect("/");
  }

  const csrfToken = await getCsrfToken(request);

  return {
    googleEnabled: isGoogleConfigured(),
    csrfToken,
  };
}

/** Lower-cased, trimmed email; "" when unset. */
function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * Bootstrap rule: a user without a Staff row is auto-provisioned as OWNER
 * only when (a) the Staff table is empty (first-ever admin) AND (b) their
 * email equals SUPER_ADMIN_EMAIL, read from process.env only. Everyone else
 * (including the SUPER_ADMIN_EMAIL user once any Staff exists, e.g. after
 * being removed by another owner) gets the normal "not authorized" error.
 */
async function maybeBootstrapFirstOwner(
  prisma: typeof import("@secretlobby/db").prisma,
  user: { id: string; email: string },
) {
  const configuredEmail = normalizeEmail(process.env.SUPER_ADMIN_EMAIL);
  if (!configuredEmail || normalizeEmail(user.email) !== configuredEmail) {
    return null;
  }
  const totalStaff = await prisma.staff.count();
  if (totalStaff !== 0) {
    return null;
  }
  return prisma.staff.upsert({
    where: { userId: user.id },
    update: { role: "OWNER" },
    create: { userId: user.id, role: "OWNER" },
  });
}

export async function action({ request }: Route.ActionArgs) {
  const { csrfProtect } = await import("@secretlobby/auth/csrf");
  const { checkRateLimit, createRateLimitResponse, RATE_LIMIT_CONFIGS, resetRateLimit } = await import(
    "@secretlobby/auth/rate-limit"
  );

  // Verify CSRF token (uses HMAC validation - no session needed)
  await csrfProtect(request);

  // Check rate limit before processing
  const rateLimitResult = await checkRateLimit(request, RATE_LIMIT_CONFIGS.LOGIN);
  if (!rateLimitResult.allowed) {
    return createRateLimitResponse(rateLimitResult);
  }

  const formData = await request.formData();
  const email = formData.get("email");
  const password = formData.get("password");

  if (typeof email !== "string" || typeof password !== "string") {
    return { error: "Invalid form data" };
  }

  const result = await authenticateWithPassword(email, password);

  if (!result.success) {
    if (result.error === "account_locked") {
      return { error: `Account locked. Try again after ${result.lockedUntil.toLocaleTimeString()}.` };
    }
    return { error: "Invalid email or password" };
  }

  const user = result.user;

  const { prisma } = await import("@secretlobby/db");
  // Look up staff by related user email to avoid any ID mismatches
  let staff = await prisma.staff.findFirst({
    where: {
      user: {
        email: user.email.toLowerCase(),
      },
    },
  });

  // Bootstrap the first OWNER (SUPER_ADMIN_EMAIL only, empty Staff table only).
  if (!staff) {
    staff = await maybeBootstrapFirstOwner(prisma, user);
  }

  if (!staff) {
    return { error: "This account does not have Super Admin access." };
  }

  // Reset rate limit on successful login
  await resetRateLimit(request, RATE_LIMIT_CONFIGS.LOGIN);

  return createSessionResponse(
    {
      // Super-admin access is granted by `staffRole` (re-verified against
      // the Staff table on every request), never by `isAdmin` /
      // `currentAccountRole`, which are console account roles.
      isAuthenticated: true,
      userId: user.id,
      userEmail: user.email,
      userName: user.name || undefined,
      staffRole: staff.role,
    },
    request,
    "/"
  );
}

export default function SuperAdminLogin() {
  const { googleEnabled, csrfToken } = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="w-full max-w-md p-8">
        <div className="card p-8 shadow-2xl rounded-2xl">
          <div className="text-center mb-8">
            <div className="w-16 h-16 mx-auto mb-4 rounded-full bg-red-600 flex items-center justify-center">
              <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <h1 className="text-2xl font-bold">Super Admin</h1>
            <p className="text-theme-secondary mt-2">Restricted access</p>
          </div>

          {actionData?.error && (
            <div className="mb-6 text-red-400 text-sm text-center bg-red-500/10 py-3 px-4 rounded-lg">
              {actionData.error}
            </div>
          )}

          <Form method="post" className="space-y-4">
            <input type="hidden" name="_csrf" value={csrfToken} />
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-theme-primary mb-1">
                Email
              </label>
              <input
                type="email"
                id="email"
                name="email"
                placeholder="admin@example.com"
                required
                autoComplete="email"
                className="w-full px-4 py-3 rounded-lg bg-theme-tertiary border border-theme text-theme-primary placeholder:text-theme-muted focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              />
            </div>
            <div>
              <label htmlFor="password" className="block text-sm font-medium text-theme-primary mb-1">
                Password
              </label>
              <input
                type="password"
                id="password"
                name="password"
                placeholder="Your password"
                required
                autoComplete="current-password"
                className="w-full px-4 py-3 rounded-lg bg-theme-tertiary border border-theme text-theme-primary placeholder:text-theme-muted focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)]"
              />
            </div>
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 px-4 btn-primary font-semibold rounded-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] disabled:opacity-50"
            >
              {isSubmitting ? "Signing in..." : "Sign In"}
            </button>
          </Form>
        </div>
      </div>
    </div>
  );
}
