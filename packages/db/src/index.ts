import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";
export { downloadViewInclude, notificationViewInclude, toDownloadView, toNotificationView } from "./views.js";

export function createPrismaClient(databaseUrl?: string): PrismaClient {
  return new PrismaClient(databaseUrl ? { datasourceUrl: databaseUrl } : undefined);
}
