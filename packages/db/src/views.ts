import type { DownloadJob } from "@prisma/client";
import type { DownloadView } from "@hivelive/shared";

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
