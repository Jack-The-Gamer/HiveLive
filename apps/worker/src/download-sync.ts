import type { EventPublisher } from "@hivelive/shared/node";
import {
  downloadViewInclude,
  loadP2pConfig,
  toDownloadView,
  type DownloadJob,
  type DownloadStatus,
  type PrismaClient,
} from "@hivelive/db";
import { ACTIVE_DOWNLOAD_STATUSES } from "@hivelive/shared";
import { publishEvent, type SecretBox } from "@hivelive/shared/node";
import { resolveClient, type BuiltinClient, type TorrentClient, type TorrentInfo } from "@hivelive/torrent-clients";
import { planBuiltinDownloads, type DownloadHold, type PolicyTorrent } from "./download-policy.js";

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
  seedingSince?: Date | null;
  downloadHold?: string | null;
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
    job.errorMessage !== u.errorMessage ||
    (u.downloadHold !== undefined && job.downloadHold !== u.downloadHold) ||
    (u.seedingSince !== undefined && (job.seedingSince?.getTime() ?? null) !== (u.seedingSince?.getTime() ?? null))
  );
}

/** A slot-held torrent stays "queued". Seeding time starts the first time it is seeding, and a running torrent drops its hold. */
function tracked(job: DownloadJob, update: JobUpdate): JobUpdate {
  const running = update.status === "DOWNLOADING" || update.status === "SEEDING";
  const status = update.status === "PAUSED" && job.downloadHold === "slot" ? "QUEUED" : update.status;
  const downloadHold = running ? null : job.downloadHold;
  let seedingSince = job.seedingSince;
  if (status === "SEEDING") seedingSince ??= new Date();
  if (status === "DOWNLOADING" || status === "QUEUED") seedingSince = null;
  job.downloadHold = downloadHold;
  job.seedingSince = seedingSince;
  return { ...update, status, downloadHold, seedingSince };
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
      // SEEDING stays in the list so a ratio or a time limit can pause it. qBittorrent and Transmission report it and, when nothing changed, it isn't written.
      const jobs = await prisma.downloadJob.findMany({
        where: { status: { in: [...ACTIVE_DOWNLOAD_STATUSES, "SEEDING"] } },
      });
      if (jobs.length === 0) return;
      const client = await clientFor();
      usingBuiltin = client !== null && client === deps.builtin;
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
          await apply(job, tracked(job, fromTorrent(job, torrent)));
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
      await enforce(client, jobs, torrents);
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

  /** Titles the people's library wants kept seeding, so a ratio or time limit doesn't stop them. */
  async function keepSeeding(): Promise<Set<string>> {
    const { settings } = await loadP2pConfig(prisma);
    if (!settings.contribute || settings.paused) return new Set();
    const rows = await prisma.downloadJob.findMany({
      where: {
        status: "COMPLETE",
        infoHash: { not: null },
        libraryItemId: settings.scope === "selected" ? { in: settings.libraryItemIds } : { not: null },
      },
      select: { infoHash: true },
    });
    return new Set(rows.flatMap((row) => (row.infoHash ? [row.infoHash.toLowerCase()] : [])));
  }

  async function enforce(client: TorrentClient, jobs: DownloadJob[], torrents: Map<string, TorrentInfo>): Promise<void> {
    if (!deps.builtin || client !== deps.builtin) return;
    const config = await prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
    const limits = !config || config.type === "builtin" ? config : null;
    if (!limits?.seedRatio && !limits?.seedHours && !limits?.maxActive) return;
    const keep = limits?.seedRatio || limits?.seedHours ? await keepSeeding() : new Set<string>();
    const rows: PolicyTorrent[] = [];
    for (const job of jobs) {
      const hash = job.clientJobId?.toLowerCase();
      const torrent = hash ? torrents.get(hash) : undefined;
      if (!hash || !torrent) continue;
      const hold = job.downloadHold === "slot" || job.downloadHold === "seed" ? job.downloadHold : null;
      rows.push({
        hash,
        status: torrent.status,
        progress: torrent.progress,
        sizeBytes: torrent.sizeBytes,
        uploadedBytes: torrent.uploadedBytes ?? 0,
        addedAt: job.createdAt.getTime(),
        seedingSince: job.seedingSince?.getTime() ?? null,
        hold,
      });
    }
    const plan = planBuiltinDownloads(rows, {
      now: Date.now(),
      maxActive: limits?.maxActive ?? null,
      seedRatio: limits?.seedRatio ?? null,
      seedHours: limits?.seedHours ?? null,
      keepSeeding: keep,
    });
    for (const item of plan.pause) await holdTorrent(client, jobs, item.hash, item.hold);
    for (const hash of plan.resume) await releaseTorrent(client, jobs, hash);
  }

  async function holdTorrent(client: TorrentClient, jobs: DownloadJob[], hash: string, hold: DownloadHold): Promise<void> {
    const job = jobs.find((row) => row.clientJobId?.toLowerCase() === hash);
    if (!job) return;
    await client.pause([hash]);
    const status: DownloadStatus = hold === "slot" ? "QUEUED" : "PAUSED";
    if (job.downloadHold === hold && job.status === status) return;
    const saved = await prisma.downloadJob.update({
      where: { id: job.id },
      data: { downloadHold: hold, status, downloadSpeed: null, eta: null },
      include: downloadViewInclude,
    });
    job.downloadHold = hold;
    job.status = status;
    await publishEvent(events, { type: "download:updated", download: toDownloadView(saved) });
  }

  async function releaseTorrent(client: TorrentClient, jobs: DownloadJob[], hash: string): Promise<void> {
    const job = jobs.find((row) => row.clientJobId?.toLowerCase() === hash);
    if (!job) return;
    await client.resume([hash]);
    if (job.downloadHold === null) return;
    const saved = await prisma.downloadJob.update({
      where: { id: job.id },
      data: { downloadHold: null, status: "DOWNLOADING" },
      include: downloadViewInclude,
    });
    job.downloadHold = null;
    job.status = "DOWNLOADING";
    await publishEvent(events, { type: "download:updated", download: toDownloadView(saved) });
  }

  let timer: NodeJS.Timeout | undefined;
  let pending: NodeJS.Timeout | undefined;
  let usingBuiltin = false;
  let stopEvents: (() => void) | undefined;

  function arm() {
    clearTimeout(timer);
    const wait = deps.intervalMs ?? (usingBuiltin ? 30_000 : 2_000);
    timer = setTimeout(() => void tick().finally(arm), wait);
  }

  return {
    tick,
    start() {
      if (timer) return;
      // The built-in client reports progress itself. The timer is only a backstop, and for qBittorrent or Transmission.
      stopEvents = deps.builtin?.engine.onDownload(() => {
        if (pending) return;
        pending = setTimeout(() => {
          pending = undefined;
          if (usingBuiltin) void tick();
        }, 500);
      });
      arm();
    },
    stop() {
      clearTimeout(timer);
      clearTimeout(pending);
      timer = undefined;
      pending = undefined;
      stopEvents?.();
      stopEvents = undefined;
    },
  };
}
