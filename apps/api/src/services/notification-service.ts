import type { JobQueue } from "@hivelive/runtime";
import { notificationViewInclude, toNotificationView, type PrismaClient } from "@hivelive/db";
import { cachedImageUrl, type FollowedShowView } from "@hivelive/shared";
import type { CheckEpisodesJobData, NotificationSettingsView, NotificationsResponse, WebhookInput, WebhookType } from "@hivelive/shared";
import { WebhookError, type SecretBox } from "@hivelive/shared/node";
import { deliverNotification, type PluginManager } from "@hivelive/plugins";
import { isPluginType, pluginIdOf } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";

const LIST_LIMIT = 50;
/** Notifications older than this are cleaned up when the list is read. */
const KEEP_DAYS = 90;

/**
 * Following shows, the notification list (the bell) and each user's webhook (blueprint §5.2). The worker
 * creates notifications; this reads and manages them.
 */
export class NotificationService {
  constructor(
    private readonly deps: {
      prisma: PrismaClient;
      secrets: SecretBox;
      checkQueue: Pick<JobQueue<CheckEpisodesJobData>, "add">;
      allowLocalhostWebhooks: boolean;
      publicUrl: string | null;
      plugins: PluginManager | null;
    },
  ) {}

  // ---- following ----

  async isFollowing(userId: string, libraryItemId: string): Promise<boolean> {
    return (await this.deps.prisma.notificationRule.count({ where: { userId, libraryItemId } })) > 0;
  }

  async follow(userId: string, libraryItemId: string): Promise<void> {
    const { prisma } = this.deps;
    const item = await prisma.libraryItem.findUnique({ where: { id: libraryItemId }, select: { type: true } });
    if (!item) throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");
    if (item.type === "MOVIE") throw new HttpError(422, "NOT_A_SHOW", "Only shows have new episodes to follow");
    await prisma.notificationRule.upsert({
      where: { userId_libraryItemId: { userId, libraryItemId } },
      create: { userId, libraryItemId },
      update: {},
    });
    // Fetch its episode list now, rather than at the next scheduled check.
    await this.deps.checkQueue.add("check", { libraryItemId }, { removeOnComplete: 50, removeOnFail: 50 });
  }

  async following(userId: string): Promise<FollowedShowView[]> {
    const rules = await this.deps.prisma.notificationRule.findMany({
      where: { userId },
      include: { libraryItem: { select: { id: true, title: true, posterUrl: true, airingStatus: true } } },
      orderBy: { libraryItem: { title: "asc" } },
    });
    return rules.map(({ libraryItem: i }) => ({ id: i.id, title: i.title, posterUrl: cachedImageUrl(i.posterUrl), airingStatus: i.airingStatus }));
  }

  async unfollow(userId: string, libraryItemId: string): Promise<void> {
    await this.deps.prisma.notificationRule.deleteMany({ where: { userId, libraryItemId } });
  }

  /** Admin: check every followed show now. */
  async checkNow(): Promise<void> {
    await this.deps.checkQueue.add("check", {}, { removeOnComplete: 50, removeOnFail: 50 });
  }

  // ---- the bell ----

  async list(userId: string): Promise<NotificationsResponse> {
    const { prisma } = this.deps;
    await prisma.notification.deleteMany({ where: { userId, createdAt: { lt: new Date(Date.now() - KEEP_DAYS * 86_400_000) } } });
    const [rows, unread] = await Promise.all([
      prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: LIST_LIMIT, include: notificationViewInclude }),
      prisma.notification.count({ where: { userId, readAt: null } }),
    ]);
    return { items: rows.map(toNotificationView), unread };
  }

  async markRead(userId: string, ids?: string[]): Promise<void> {
    await this.deps.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
      data: { readAt: new Date() },
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.deps.prisma.notification.deleteMany({ where: { userId, id } });
  }

  // ---- webhook ----

  async settings(userId: string): Promise<NotificationSettingsView> {
    const row = await this.deps.prisma.notificationSettings.findUnique({ where: { userId } });
    if (!row) return { webhook: null };
    let host = "";
    if (isPluginType(row.webhookType)) {
      // For a plugin, show its name; its settings may hold secrets.
      const manifest = await this.deps.plugins?.manifest(pluginIdOf(row.webhookType));
      host = manifest?.name ?? "(plugin removed)";
      return { webhook: { type: row.webhookType as `plugin:${string}`, host } };
    }
    try {
      host = new URL(this.deps.secrets.decrypt(row.webhookUrlEnc)).host;
    } catch {
      host = "(unreadable)";
    }
    return { webhook: { type: row.webhookType as WebhookType, host } };
  }

  /** The URL for built-in webhooks; the settings as JSON for plugins. */
  private payload(input: WebhookInput): string {
    return "url" in input ? input.url : JSON.stringify(input.config);
  }

  private async send(input: WebhookInput, message: { title: string; body: string | null }) {
    try {
      await deliverNotification(this.deps.plugins, input.type, this.payload(input), { ...message, url: this.deps.publicUrl }, {
        allowLocalhost: this.deps.allowLocalhostWebhooks,
      });
    } catch (err) {
      if (err instanceof WebhookError) throw new HttpError(422, "WEBHOOK_FAILED", err.message);
      throw err;
    }
  }

  /** Saves after a successful test message, so a typo doesn't silently swallow notifications. */
  async saveWebhook(userId: string, input: WebhookInput): Promise<NotificationSettingsView> {
    await this.send(input, { title: "HiveLive is connected", body: "New episodes of shows you follow will show up here." });
    const data = { webhookType: input.type, webhookUrlEnc: this.deps.secrets.encrypt(this.payload(input)) };
    await this.deps.prisma.notificationSettings.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    return this.settings(userId);
  }

  async testWebhook(input: WebhookInput): Promise<void> {
    await this.send(input, { title: "Test from HiveLive", body: "If you can read this, notifications will reach you." });
  }

  async removeWebhook(userId: string): Promise<void> {
    await this.deps.prisma.notificationSettings.deleteMany({ where: { userId } });
  }
}
