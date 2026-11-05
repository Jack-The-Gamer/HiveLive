import type { QueuedJob } from "@hivelive/runtime";
import type { EventPublisher } from "@hivelive/shared/node";
import { notificationViewInclude, Prisma, toNotificationView, type PrismaClient } from "@hivelive/db";
import type { EpisodeSync } from "@hivelive/metadata-adapters";
import type { CheckEpisodesJobData, NotificationKind, NotificationView } from "@hivelive/shared";
import { publishEvent, type SecretBox } from "@hivelive/shared/node";
import { deliverNotification, type PluginManager } from "@hivelive/plugins";

export interface NotifierDeps {
  prisma: PrismaClient;
  events: EventPublisher;
  secrets: SecretBox;
  sync: EpisodeSync;
  /** e.g. https://hivelive.example.com, for links in webhook messages. */
  publicUrl?: string;
  allowLocalhostWebhooks?: boolean;
  /** For users whose channel is a notification plugin. */
  plugins?: PluginManager;
  log?: Pick<Console, "info" | "warn">;
}

/** Ended shows are rechecked weekly anyway (revivals happen); others every run. */
const ENDED_RECHECK_MS = 7 * 86_400_000;

const pad = (n: number) => String(n).padStart(2, "0");
const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/**
 * New-episode notifications (blueprint §5.2 NotificationService, Phase 4): a scheduled job refreshes followed
 * shows' episode lists and tells followers about episodes that aired; organizing tells them when one arrives.
 * Each user gets a notification in the app (bell + live event) and on their webhook, if they set one.
 */
export function createNotifier(deps: NotifierDeps) {
  const { prisma, log = console } = deps;

  function link(view: NotificationView): string | null {
    if (!deps.publicUrl || !view.link) return null;
    const base = deps.publicUrl.replace(/\/+$/, "");
    if (view.link.kind === "play") return `${base}/watch/${view.link.fileId}`;
    if (view.link.kind === "search") return `${base}/search?q=${encodeURIComponent(view.link.q)}`;
    return `${base}/library/${view.link.libraryItemId}`;
  }

  async function deliver(userId: string, view: NotificationView): Promise<void> {
    await publishEvent(deps.events, { type: "notification:new", userId, notification: view });
    const settings = await prisma.notificationSettings.findUnique({ where: { userId } });
    if (!settings) return;
    try {
      await deliverNotification(
        deps.plugins ?? null,
        settings.webhookType,
        deps.secrets.decrypt(settings.webhookUrlEnc),
        { title: view.title, body: view.body, url: link(view) },
        { allowLocalhost: deps.allowLocalhostWebhooks },
      );
    } catch (err) {
      log.warn(`Webhook for user ${userId} failed: ${(err as Error).message}`);
    }
  }

  /** Creates the notification unless this user already got this one; returns whether it's new. */
  async function create(userId: string, kind: NotificationKind, episodeId: string, libraryItemId: string, title: string, body: string | null) {
    try {
      const row = await prisma.notification.create({
        data: { userId, kind, episodeId, libraryItemId, title, body },
        include: notificationViewInclude,
      });
      await deliver(userId, toNotificationView(row));
      return true;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false; // already told them
      throw err;
    }
  }

  /** Followers hear about episodes that have aired since they followed and aren't in the library yet. */
  async function notifyAired(libraryItemId: string): Promise<number> {
    const rules = await prisma.notificationRule.findMany({ where: { libraryItemId } });
    if (rules.length === 0) return 0;
    const item = await prisma.libraryItem.findUniqueOrThrow({ where: { id: libraryItemId }, select: { title: true } });
    const earliest = new Date(Math.min(...rules.map((r) => startOfUtcDay(r.createdAt).getTime())));
    const aired = await prisma.episode.findMany({
      where: { season: { libraryItemId }, airDate: { gte: earliest, lte: new Date() }, file: null },
      include: { season: { select: { seasonNumber: true } } },
    });
    let sent = 0;
    for (const rule of rules) {
      const since = startOfUtcDay(rule.createdAt);
      for (const e of aired.filter((e) => e.airDate! >= since)) {
        const code = `S${pad(e.season.seasonNumber)}E${pad(e.episodeNumber)}`;
        if (await create(rule.userId, "episode-aired", e.id, libraryItemId, `${item.title} ${code} is out`, e.title)) sent++;
      }
    }
    return sent;
  }

  /** Called after organizing: tell followers that these episodes are ready to watch. */
  async function episodesAdded(mediaFileIds: string[]): Promise<number> {
    const files = await prisma.mediaFile.findMany({
      where: { id: { in: mediaFileIds }, episodeId: { not: null } },
      include: { episode: { include: { season: { include: { libraryItem: { include: { notificationRules: true } } } } } } },
    });
    let sent = 0;
    for (const f of files) {
      const e = f.episode!;
      const item = e.season.libraryItem;
      const code = `S${pad(e.season.seasonNumber)}E${pad(e.episodeNumber)}`;
      for (const rule of item.notificationRules) {
        if (await create(rule.userId, "episode-added", e.id, item.id, `${item.title} ${code} is ready to watch`, e.title)) sent++;
      }
    }
    return sent;
  }

  /** Followed shows due a check: still airing (or not checked yet), plus ended ones once a week. */
  async function dueShows(): Promise<string[]> {
    const followed = await prisma.libraryItem.findMany({
      where: { notificationRules: { some: {} }, type: { not: "MOVIE" } },
      select: { id: true, airingStatus: true, episodesSyncedAt: true },
    });
    const now = Date.now();
    return followed
      .filter((i) => i.airingStatus !== "ended" || !i.episodesSyncedAt || now - i.episodesSyncedAt.getTime() > ENDED_RECHECK_MS)
      .map((i) => i.id);
  }

  async function check(libraryItemId?: string): Promise<{ shows: number; sent: number }> {
    const ids = libraryItemId ? [libraryItemId] : await dueShows();
    let sent = 0;
    for (const id of ids) {
      try {
        await deps.sync.sync(id);
      } catch (err) {
        // Still notify from what we already know; the next run retries the lookup.
        log.warn(`Episode check for ${id} failed: ${(err as Error).message}`);
      }
      sent += await notifyAired(id);
    }
    if (ids.length) log.info(`Checked ${ids.length} followed show(s) for new episodes; ${sent} notification(s)`);
    return { shows: ids.length, sent };
  }

  const processor = async (job: QueuedJob<CheckEpisodesJobData>) => check(job.data.libraryItemId);

  return { check, notifyAired, episodesAdded, processor };
}

export type Notifier = ReturnType<typeof createNotifier>;
