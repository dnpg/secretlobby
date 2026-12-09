import { prisma } from "./client.js";
import { Prisma } from "./generated/client/client.js";

export type AdminNotificationType =
  | "FEEDBACK_RECEIVED"
  | "INVITATION_REQUESTED"
  | "INVITATION_ACCEPTED";

/**
 * Writes a row for the super-admin notification bell.
 *
 * Lives in @secretlobby/db because the events that produce notifications happen
 * in the other apps (feedback in console, beta signups in marketing) while the
 * bell itself is in super-admin.
 *
 * Never throws: a notification is a side effect of the user's actual action, so
 * a failure here must not fail that action.
 */
export async function createAdminNotification(input: {
  type: AdminNotificationType;
  title: string;
  message: string;
  data?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.adminNotification.create({
      data: {
        type: input.type,
        title: input.title,
        message: input.message,
        data: (input.data ?? {}) as Prisma.InputJsonValue,
      },
    });
  } catch {
    // Intentionally swallowed — see the note above.
  }
}
