import { prisma } from "@secretlobby/db";

export async function getUnreadCount() {
  return prisma.adminNotification.count({ where: { isRead: false } });
}

export async function getNotifications(limit = 20) {
  return prisma.adminNotification.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}
