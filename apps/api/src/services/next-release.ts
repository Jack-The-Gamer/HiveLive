import { loadBadPlays, searchP2pEntries, type PrismaClient } from "@hivelive/db";
import {
  OWNED_RELEASE_SEEDERS,
  P2P_SETTINGS_KEY,
  normalizeIndexTitle,
  parseRelease,
  orderEpisodeReleases,
  p2pStoredSettingsSchema,
  type EpisodeRelease,
  type NextEpisodeOption,
  type NextEpisodePlay,
  type Quality,
  QUALITIES,
} from "@hivelive/shared";

const PREVIEW_KEY = "preview";
const qualitySet = new Set<string>(QUALITIES);

function asQuality(value: string | null | undefined): Quality | null {
  return value && qualitySet.has(value) ? (value as Quality) : null;
}

async function streamingEnabled(prisma: PrismaClient): Promise<boolean> {
  const row = await prisma.appSetting.findUnique({ where: { key: PREVIEW_KEY } });
  const value = (row?.value ?? {}) as { enabled?: boolean };
  return value.enabled === true;
}

async function libraryShared(prisma: PrismaClient): Promise<boolean> {
  const row = await prisma.appSetting.findUnique({ where: { key: P2P_SETTINGS_KEY } });
  return p2pStoredSettingsSchema.safeParse(row?.value).data?.contribute === true;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** A listing of this show's exact episode, not a season pack or a different work. */
function listsEpisode(title: string, normalizedTitle: string, season: number | null, episode: number | null, showTitle: string, wantSeason: number, wantEpisode: number): boolean {
  const show = normalizeIndexTitle(showTitle);
  const parsed = parseRelease(title);
  const parsedTitle = normalizeIndexTitle(parsed.title);
  const sameShow = parsedTitle === show || normalizedTitle === show || normalizedTitle.startsWith(`${show} `);
  if (!sameShow) return false;
  if (season != null || episode != null) return season === wantSeason && episode === wantEpisode;
  return parsed.season === wantSeason && parsed.episodes.length === 1 && parsed.episodes[0] === wantEpisode;
}

interface Slot {
  showTitle: string;
  seasonNumber: number;
  episodeNumber: number;
  episodeTitle: string | null;
  file: { id: string; resolution: string | null; sizeBytes: bigint } | null;
}

/**
 * The release auto-play starts for one episode. The library file counts as a healthy swarm. A listing
 * from the people's library is included only when sharing is on and streaming can play it, and only
 * when someone is seeding it.
 */
async function rankSlot(prisma: PrismaClient, slot: Slot, remote: boolean): Promise<NextEpisodePlay | null> {
  const bad = await loadBadPlays(prisma);
  const releases: EpisodeRelease[] = [];
  if (slot.file) {
    releases.push({
      fileId: slot.file.id,
      infoHash: null,
      title: slot.showTitle,
      sizeBytes: Number(slot.file.sizeBytes),
      quality: asQuality(slot.file.resolution),
      seeders: OWNED_RELEASE_SEEDERS,
      listedBy: OWNED_RELEASE_SEEDERS,
    });
  }
  if (remote) {
    const code = `s${pad(slot.seasonNumber)}e${pad(slot.episodeNumber)}`;
    const hits = await searchP2pEntries(prisma, `${slot.showTitle} ${code}`, "all");
    for (const hit of hits) {
      if (!listsEpisode(hit.title, hit.normalizedTitle, hit.season, hit.episode, slot.showTitle, slot.seasonNumber, slot.episodeNumber)) continue;
      releases.push({
        fileId: null,
        infoHash: hit.infoHash.toLowerCase(),
        title: hit.title,
        sizeBytes: hit.sizeBytes,
        quality: hit.quality,
        seeders: hit.seeders,
        listedBy: hit.listedBy,
        sortLast: bad.has(hit.infoHash.toLowerCase()),
      });
    }
  }
  const ordered = orderEpisodeReleases(releases);
  if (ordered.length === 0) return null;
  return {
    seasonNumber: slot.seasonNumber,
    episodeNumber: slot.episodeNumber,
    title: slot.episodeTitle,
    options: ordered.map(toOption),
  };
}

function toOption(release: EpisodeRelease): NextEpisodeOption {
  return {
    quality: release.quality,
    sizeBytes: release.sizeBytes,
    seeders: release.seeders,
    fileId: release.fileId,
    stream: release.fileId || !release.infoHash ? null : { infoHash: release.infoHash, title: release.title, sizeBytes: release.sizeBytes },
  };
}

/** The next episode in this show, and the release auto-play should start. */
export async function nextLibraryRelease(prisma: PrismaClient, episodeId: string): Promise<NextEpisodePlay | null> {
  const episode = await prisma.episode.findUnique({
    where: { id: episodeId },
    include: { season: { include: { libraryItem: true } } },
  });
  if (!episode) return null;
  const showTitle = episode.season.libraryItem.title;
  const episodes = await prisma.episode.findMany({
    where: { season: { libraryItemId: episode.season.libraryItemId } },
    include: { season: true, file: true },
  });
  episodes.sort((a, b) => a.season.seasonNumber - b.season.seasonNumber || a.episodeNumber - b.episodeNumber || a.id.localeCompare(b.id));
  const at = episodes.findIndex((row) => row.id === episodeId);
  const remote = (await streamingEnabled(prisma)) && (await libraryShared(prisma));
  for (const slot of episodes.slice(at + 1)) {
    const choice = await rankSlot(
      prisma,
      {
        showTitle,
        seasonNumber: slot.season.seasonNumber,
        episodeNumber: slot.episodeNumber,
        episodeTitle: slot.title,
        file: slot.file,
      },
      remote,
    );
    if (choice) return choice;
  }
  return null;
}

async function fileFor(prisma: PrismaClient, showTitle: string, seasonNumber: number, episodeNumber: number) {
  return prisma.mediaFile.findFirst({
    where: {
      episode: {
        episodeNumber,
        season: {
          seasonNumber,
          libraryItem: { title: { equals: showTitle, mode: "insensitive" }, type: { in: ["TV", "ANIME"] } },
        },
      },
    },
    select: { id: true, resolution: true, sizeBytes: true },
  });
}

/**
 * The episode after the one named by a torrent title, for auto-play while streaming.
 * Uses the library's episode list when this show is in it, otherwise the next numbered episode.
 */
export async function nextAfterRelease(prisma: PrismaClient, title: string): Promise<NextEpisodePlay | null> {
  const parsed = parseRelease(title);
  if (parsed.season == null || parsed.episodes.length !== 1) return null;
  const season = parsed.season;
  const episode = parsed.episodes[0]!;
  const showTitle = parsed.title;
  const item = await prisma.libraryItem.findFirst({
    where: { type: { in: ["TV", "ANIME"] }, title: { equals: showTitle, mode: "insensitive" } },
    select: { id: true },
  });
  if (item) {
    const row = await prisma.episode.findFirst({
      where: { episodeNumber: episode, season: { seasonNumber: season, libraryItemId: item.id } },
      select: { id: true },
    });
    if (row) return nextLibraryRelease(prisma, row.id);
  }
  const remote = (await streamingEnabled(prisma)) && (await libraryShared(prisma));
  const trySlot = async (seasonNumber: number, episodeNumber: number) =>
    rankSlot(
      prisma,
      { showTitle, seasonNumber, episodeNumber, episodeTitle: null, file: await fileFor(prisma, showTitle, seasonNumber, episodeNumber) },
      remote,
    );
  return (await trySlot(season, episode + 1)) ?? (await trySlot(season + 1, 1));
}
