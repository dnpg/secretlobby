import { prisma } from "@secretlobby/db";

// The producers that create notifications live in the console and marketing
// apps, so the write itself lives in @secretlobby/db. Re-exported here so this
// module stays the one place super-admin reaches for notification mutations.
export { createAdminNotification } from "@secretlobby/db";

export async function markAsRead(id: string) {
  return prisma.adminNotification.update({ where: { id }, data: { isRead: true } });
}

export async function markAllAsRead() {
  return prisma.adminNotification.updateMany({ where: { isRead: false }, data: { isRead: true } });
}
