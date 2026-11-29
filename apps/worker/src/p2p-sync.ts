import type { PrismaClient } from "@hivelive/db";
import { loadP2pConfig, replacePeerEntries, saveP2pStatus } from "@hivelive/db";
import type { KeyValueStore } from "@hivelive/runtime";
import {
  buildP2pEntries,
  P2P_MAX_ENTRIES,
  parseQuality,
  p2pActive,
  p2pIndexEndpoint,
  SEARCH_CACHE_GENERATION_KEY,
  type ContributionFile,
  type P2pIndexEndpoint,
  type P2pMediaType,
  type P2pStoredStatus,
} from "@hivelive/shared";
import { announceToIndex, P2pIndexError, sealP2pEntry, type SecretBox } from "@hivelive/shared/node";
import { resolveClient, TorrentClientError, type BuiltinClient, type TorrentClient, type TorrentInfo } from "@hivelive/torrent-clients";

export interface P2pSyncDeps {
  prisma: PrismaClient;
  secrets: SecretBox;
  kv: KeyValueStore;
  log?: Pick<Console, "info" | "warn" | "error">;
  /** Tests pass a client directly. By default the saved download client is used (or the built-in one). */
  clientFor?: () => Promise<TorrentClient | null>;
  /** This process's built-in download client, if it has one. */
  builtin?: BuiltinClient | null;
  /** Defaults to `P2P_INDEX_URL` / `P2P_INDEX_COORDINATOR` in the environment. */
  index?: P2pIndexEndpoint;
}

const MEDIA: Record<string, P2pMediaType> = { MOVIE: "movie", TV: "tv", ANIME: "anime" };

/**
 * Publishes this server's library to the P2P index and, while contribution is on, asks the download client to
 * keep those torrents seeding. Files stay where they are: only titles and infohashes are sent.
 */
export async function syncP2pIndex(deps: P2pSyncDeps): Promise<void> {
  const { prisma, secrets, kv, log = console } = deps;
  const index = deps.index ?? p2pIndexEndpoint(process.env);
  const { settings, status } = await loadP2pConfig(prisma);
  const next: P2pStoredStatus = { ...status, lastSyncAt: new Date().toISOString(), lastError: null };

  if (!p2pActive(settings) && !status.clientManaged && status.publishedCount === 0) {
    return;
  }

  const files = await loadContributions(prisma, settings.scope, settings.libraryItemIds);
  const drafts = buildP2pEntries(files);
  const truncated = drafts.length > P2P_MAX_ENTRIES;
  const listed = (truncated ? drafts.slice(0, P2P_MAX_ENTRIES) : drafts).map((draft) => sealP2pEntry(draft));
  const hashes = listed.map((entry) => entry.infoHash);

  const shouldSeed = settings.contribute && !settings.paused;
  const manageClient = shouldSeed || status.clientManaged;
  let seeding = new Set<string>();
  if (manageClient) {
    try {
      const client = await (deps.clientFor ?? (() => clientFromConfig(prisma, secrets, deps.builtin ?? null)))();
      if (client) {
        const dropped = await previouslySeeding(prisma, settings.peerId, hashes);
        if (hashes.length > 0) seeding = await alignClient(client, shouldSeed, hashes);
        if (dropped.length > 0) await alignClient(client, false, dropped);
        next.clientManaged = settings.contribute;
      }
    } catch (err) {
      next.lastError = err instanceof TorrentClientError || err instanceof Error ? err.message : "The download client didn't answer.";
      log.warn(`P2P index: ${next.lastError}`);
    }
  }

  const sharing = settings.contribute;
  const entries = listed.map((entry) => ({ ...entry, seeding: sharing && seeding.has(entry.infoHash) }));
  const errors: string[] = [];
  if (truncated) errors.push(`Only the first ${P2P_MAX_ENTRIES} titles were published.`);

  // Kept locally so pausing or turning contribution off can find the torrents this server asked to seed.
  // On the install that keeps the index, this table is the shared index.
  let listedLocally = false;
  try {
    await replacePeerEntries(prisma, settings.peerId, sharing ? entries : []);
    listedLocally = true;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : "Couldn't update the local index.");
  }

  let shared = index.coordinator && listedLocally;
  if (!index.coordinator && index.url && (sharing || status.publishedCount > 0)) {
    try {
      await announceToIndex(index.url, { peerId: settings.peerId, entries: sharing ? entries : [] }, AbortSignal.timeout(20_000));
      shared = true;
    } catch (err) {
      errors.push(err instanceof P2pIndexError ? err.message : "Couldn't reach the HiveLive index.");
    }
  } else if (!index.coordinator && !index.url && sharing) {
    errors.push("This HiveLive doesn't have the shared index address, so nothing was published.");
  }

  if (!next.lastError && errors.length > 0) next.lastError = errors[0] ?? null;
  else if (errors.length > 0 && next.lastError) next.lastError = `${next.lastError} ${errors[0]}`;
  next.publishedCount = shared && sharing ? entries.length : 0;
  next.seedingCount = sharing && !settings.paused ? seeding.size : 0;
  await saveP2pStatus(prisma, next);
  await kv.incr(SEARCH_CACHE_GENERATION_KEY);
  log.info(`P2P index: ${next.publishedCount} listed, ${next.seedingCount} seeding${next.lastError ? ` (${next.lastError})` : ""}`);
}

async function clientFromConfig(prisma: PrismaClient, secrets: SecretBox, builtin: BuiltinClient | null): Promise<TorrentClient | null> {
  const config = await prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
  return resolveClient(config, (sealed) => secrets.decrypt(sealed), builtin);
}

async function previouslySeeding(prisma: PrismaClient, peerId: string, keeping: string[]): Promise<string[]> {
  const rows = await prisma.p2pAnnouncement.findMany({ where: { peerId, seeding: true }, select: { infoHash: true } });
  const keep = new Set(keeping);
  return rows.map((row) => row.infoHash).filter((hash) => !keep.has(hash));
}

/** Resumes or pauses completed torrents. Downloads still in progress are left alone. Returns hashes now seeding. */
async function alignClient(client: TorrentClient, shouldSeed: boolean, hashes: string[]): Promise<Set<string>> {
  const listed: TorrentInfo[] = [];
  for (let i = 0; i < hashes.length; i += 100) {
    listed.push(...(await client.list({ hashes: hashes.slice(i, i + 100) })));
  }
  const wanted = new Set(hashes);
  const toResume: string[] = [];
  const toPause: string[] = [];
  const seeding = new Set<string>();
  for (const torrent of listed) {
    const hash = torrent.hash.toLowerCase();
    if (!wanted.has(hash) || torrent.progress < 0.999) continue;
    if (shouldSeed) {
      if (torrent.status === "PAUSED") toResume.push(torrent.hash);
      seeding.add(hash);
    } else if (torrent.status === "SEEDING") {
      toPause.push(torrent.hash);
    }
  }
  for (let i = 0; i < toResume.length; i += 100) await client.resume(toResume.slice(i, i + 100));
  for (let i = 0; i < toPause.length; i += 100) await client.pause(toPause.slice(i, i + 100));
  return seeding;
}

async function loadContributions(prisma: PrismaClient, scope: "all" | "selected", ids: string[]): Promise<ContributionFile[]> {
  if (scope === "selected" && ids.length === 0) return [];
  const jobs = await prisma.downloadJob.findMany({
    where: {
      infoHash: { not: null },
      status: "COMPLETE",
      libraryItemId: scope === "selected" ? { in: ids } : { not: null },
    },
    select: {
      infoHash: true,
      title: true,
      sizeBytes: true,
      libraryItem: { select: { type: true, title: true, year: true, tmdbId: true } },
      mediaFile: {
        select: {
          sizeBytes: true,
          resolution: true,
          probe: true,
          episode: { select: { episodeNumber: true, title: true, season: { select: { seasonNumber: true } } } },
        },
      },
    },
  });

  const files: ContributionFile[] = [];
  for (const job of jobs) {
    if (!job.infoHash || !job.libraryItem) continue;
    const episode = job.mediaFile?.episode ?? null;
    const release = job.title;
    files.push({
      infoHash: job.infoHash,
      title: job.libraryItem.title,
      year: job.libraryItem.year,
      mediaType: MEDIA[job.libraryItem.type] ?? "movie",
      tmdbId: job.libraryItem.tmdbId,
      sizeBytes: Number(job.sizeBytes ?? job.mediaFile?.sizeBytes ?? 0),
      quality: parseQuality(`${job.mediaFile?.resolution ?? ""} ${release}`),
      language: languageOf(job.mediaFile?.probe),
      season: episode?.season.seasonNumber ?? null,
      episode: episode?.episodeNumber ?? null,
      episodeTitle: episode?.title ?? null,
    });
  }
  return files;
}

function languageOf(probe: unknown): string | null {
  if (!probe || typeof probe !== "object" || !("audio" in probe)) return null;
  const audio = (probe as { audio?: Array<{ language?: string | null; isDefault?: boolean }> }).audio;
  if (!Array.isArray(audio)) return null;
  const pick = audio.find((track) => track.isDefault && track.language) ?? audio.find((track) => track.language);
  return pick?.language && /^[a-z]{2}$/.test(pick.language) ? pick.language : null;
}
