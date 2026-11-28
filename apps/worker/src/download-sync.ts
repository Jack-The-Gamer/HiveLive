import type { EventPublisher } from "@hivelive/shared/node";
import {
  downloadViewInclude,
  toDownloadView,
  type DownloadJob,
  type DownloadStatus,
  type PrismaClient,
} from "@hivelive/db";
import { ACTIVE_DOWNLOAD_STATUSES } from "@hivelive/shared";
import { publishEvent, type SecretBox } from "@hivelive/shared/node";
import { resolveClient, type BuiltinClient, type TorrentClient, type TorrentInfo } from "@hivelive/torrent-clients";

/** How long a torrent may be missing from the client (e.g. still fetching a .torrent URL) before we call it lost. */
const MISSING_GRACE_MS = 60_000;

export interface DownloadSyncDeps {
  prisma: PrismaClient;
  events: EventPublisher;
  secrets: SecretBox;
  intervalMs?: number;
  /** This process's built-in download client, used when no other client is saved. */
  builtin?: BuiltinClient | null;
  log?: Pick<Console, "info" | "error">;
  /** Called once when a download finishes (organizing into the library hooks in here). */
  onCompleted?: (job: DownloadJob) => Promise<void>;
}

type JobUpdate = {
  status: DownloadStatus;
  progress?: number;
  downloadSpeed: number | null;
  eta: number | null;
  sizeBytes?: bigint | null;
  downloadedPath?: string | null;
  errorMessage: string | null;
};

/** The speed/ETA columns are 32-bit ints; never let an odd client value break the sync. */
const INT32_MAX = 2_147_483_647;
const clampInt = (n: number | null) => (n === null ? null : Math.min(Math.max(0, Math.round(n)), INT32_MAX));

function fromTorrent(job: DownloadJob, t: TorrentInfo): JobUpdate {
  const downloading = t.status === "DOWNLOADING";
  return {
    status: t.status,
    progress: t.progress,
    downloadSpeed: downloading ? clampInt(t.downloadSpeed) : null,
    eta: downloading ? clampInt(t.eta) : null,
    sizeBytes: t.sizeBytes ? BigInt(t.sizeBytes) : job.sizeBytes,
    downloadedPath: t.contentPath,
    errorMessage: t.status === "FAILED" ? `The download client reports the torrent as "${t.rawState}"` : null,
  };
}

function changed(job: DownloadJob, u: JobUpdate): boolean {
  return (
    job.status !== u.status ||
    (u.progress !== undefined && Math.abs(job.progress - u.progress) >= 0.001) ||
    job.downloadSpeed !== u.downloadSpeed ||
    job.eta !== u.eta ||
    (u.sizeBytes !== undefined && job.sizeBytes !== u.sizeBytes) ||
    (u.downloadedPath !== undefined && job.downloadedPath !== u.downloadedPath) ||
    job.errorMessage !== u.errorMessage
  );
}

/**
 * Polls the download client for active jobs and mirrors progress into Postgres,
 * publishing a realtime event for every change (blueprint §8.2).
 */
export function createDownloadSync(deps: DownloadSyncDeps) {
  const { prisma, events, secrets, log = console } = deps;
  let cached: { key: string; client: TorrentClient | null } | null = null;
  let lastError: string | null = null;
  let running = false;

  async function clientFor(): Promise<TorrentClient | null> {
    const config = await prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
    const key = config ? `${config.id}:${config.updatedAt.getTime()}` : "none";
    if (cached?.key !== key) cached = { key, client: resolveClient(config, (s) => secrets.decrypt(s), deps.builtin ?? null) };
    return cached.client;
  }

  async function apply(job: DownloadJob, update: JobUpdate): Promise<void> {
    if (!changed(job, update)) return;
    const saved = await prisma.downloadJob.update({ where: { id: job.id }, data: update, include: downloadViewInclude });
    await publishEvent(events, { type: "download:updated", download: toDownloadView(saved) });
    if (job.status !== "SEEDING" && saved.status === "SEEDING") {
      log.info(`Download finished: ${saved.title}`);
      await deps.onCompleted?.(saved);
    }
  }

  async function tick(): Promise<void> {
    if (running) return; // a slow client shouldn't stack up overlapping syncs
    running = true;
    try {
      const jobs = await prisma.downloadJob.findMany({ where: { status: { in: [...ACTIVE_DOWNLOAD_STATUSES] } } });
      if (jobs.length === 0) return;
      const client = await clientFor();
      if (!client) return;

      // Jobs added from a .torrent URL don't know their hash until the client has fetched the file.
      for (const job of jobs.filter((j) => !j.clientJobId)) {
        const [found] = await client.list({ tag: `hivelive-${job.id}` });
        if (found) {
          job.clientJobId = found.hash;
          job.infoHash ??= found.hash;
          await prisma.downloadJob.update({
            where: { id: job.id },
            data: { clientJobId: found.hash, infoHash: job.infoHash },
          });
        }
      }

      const hashes = jobs.flatMap((j) => (j.clientJobId ? [j.clientJobId] : []));
      const torrents = new Map((await client.list({ hashes })).map((t) => [t.hash, t]));

      for (const job of jobs) {
        const torrent = job.clientJobId ? torrents.get(job.clientJobId) : undefined;
        if (torrent) {
          await apply(job, fromTorrent(job, torrent));
        } else if (Date.now() - job.createdAt.getTime() > MISSING_GRACE_MS) {
          await apply(job, {
            status: "FAILED",
            downloadSpeed: null,
            eta: null,
            errorMessage: job.clientJobId
              ? "This torrent was removed from the download client outside HiveLive"
              : "The download client never picked up this torrent",
          });
        }
      }
      lastError = null;
    } catch (err) {
      // Log each distinct problem once instead of every 2 seconds.
      const message = err instanceof Error ? err.message : String(err);
      if (message !== lastError) log.error(`Download sync failed: ${message}`);
      lastError = message;
    } finally {
      running = false;
    }
  }

  let timer: NodeJS.Timeout | undefined;
  return {
    tick,
    start() {
      timer ??= setInterval(() => void tick(), deps.intervalMs ?? 2_000);
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
