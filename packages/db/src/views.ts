import type { DownloadJob, Notification } from "@prisma/client";
import { cachedImageUrl, type DownloadView, type NotificationKind, type NotificationLink, type NotificationView } from "@hivelive/shared";

/** Include this when loading jobs that will be turned into views. */
export const downloadViewInclude = { user: { select: { username: true } } } as const;

export function toDownloadView(job: DownloadJob & { user: { username: string } }): DownloadView {
  return {
    id: job.id,
    title: job.title,
    status: job.status,
    progress: job.progress,
    downloadSpeed: job.downloadSpeed,
    eta: job.eta,
    sizeBytes: job.sizeBytes === null ? null : Number(job.sizeBytes),
    infoHash: job.infoHash,
    indexerName: job.indexerName,
    errorMessage: job.errorMessage,
    libraryItemId: job.libraryItemId,
    addedBy: job.user.username,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

/** Include this when loading notifications that will be turned into views. */
export const notificationViewInclude = {
  libraryItem: { select: { title: true, posterUrl: true } },
  episode: { select: { file: { select: { id: true } }, episodeNumber: true, season: { select: { seasonNumber: true } } } },
} as const;

type NotificationRow = Notification & {
  libraryItem: { title: string; posterUrl: string | null } | null;
  episode: { file: { id: string } | null; episodeNumber: number; season: { seasonNumber: number } } | null;
};

const pad = (n: number) => String(n).padStart(2, "0");

export function toNotificationView(n: NotificationRow): NotificationView {
  let link: NotificationLink | null = n.libraryItemId ? { kind: "title", libraryItemId: n.libraryItemId } : null;
  if (n.episode?.file) link = { kind: "play", fileId: n.episode.file.id };
  else if (n.kind === "episode-aired" && n.libraryItem && n.episode) {
    link = { kind: "search", q: `${n.libraryItem.title} S${pad(n.episode.season.seasonNumber)}E${pad(n.episode.episodeNumber)}` };
  }
  return {
    id: n.id,
    kind: n.kind as NotificationKind,
    title: n.title,
    body: n.body,
    createdAt: n.createdAt.toISOString(),
    read: n.readAt !== null,
    libraryItemId: n.libraryItemId,
    posterUrl: cachedImageUrl(n.libraryItem?.posterUrl),
    link,
  };
}
