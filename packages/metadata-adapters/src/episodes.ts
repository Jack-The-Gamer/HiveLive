import type { PrismaClient } from "@hivelive/db";
import type { AniListClient } from "./anilist.js";
import type { TmdbClient } from "./tmdb.js";
import { MetadataError, type EpisodeDetails } from "./types.js";

export type AiringStatus = "airing" | "ended" | "upcoming";

const TMDB_STATUS: Record<string, AiringStatus> = {
  "Returning Series": "airing",
  "In Production": "upcoming",
  Planned: "upcoming",
  Pilot: "upcoming",
  Ended: "ended",
  Canceled: "ended",
};
const ANILIST_STATUS: Record<string, AiringStatus> = {
  RELEASING: "airing",
  NOT_YET_RELEASED: "upcoming",
  FINISHED: "ended",
  CANCELLED: "ended",
  HIATUS: "airing",
};

export interface EpisodeSyncResult {
  airingStatus: AiringStatus | null;
  /** Episodes that didn't exist in the library before this sync. */
  created: number;
}

/**
 * Brings a show's full episode list into the library, including episodes you don't have yet (blueprint §9
 * step 5), so followers can be told when new ones air. TMDB for TV; AniList's airing schedule for anime.
 * Specials (season 0) are only synced if the library already has some.
 */
export function createEpisodeSync(deps: { prisma: PrismaClient; getTmdb: () => Promise<TmdbClient | null>; anilist: AniListClient }) {
  const { prisma } = deps;

  async function upsertSeason(libraryItemId: string, seasonNumber: number, episodes: EpisodeDetails[]): Promise<number> {
    const season = await prisma.season.upsert({
      where: { libraryItemId_seasonNumber: { libraryItemId, seasonNumber } },
      create: { libraryItemId, seasonNumber },
      update: {},
      include: { episodes: { select: { id: true, episodeNumber: true } } },
    });
    const existing = new Map(season.episodes.map((e) => [e.episodeNumber, e.id]));
    let created = 0;
    for (const e of episodes) {
      const data = { title: e.title, overview: e.overview, airDate: e.airDate, stillUrl: e.stillUrl };
      const id = existing.get(e.episodeNumber);
      if (id) {
        await prisma.episode.update({ where: { id }, data });
      } else {
        await prisma.episode.create({ data: { seasonId: season.id, episodeNumber: e.episodeNumber, ...data } });
        created++;
      }
    }
    return created;
  }

  async function sync(libraryItemId: string): Promise<EpisodeSyncResult | null> {
    const item = await prisma.libraryItem.findUnique({
      where: { id: libraryItemId },
      include: { seasons: { select: { seasonNumber: true } } },
    });
    if (!item || item.type === "MOVIE" || item.matchStatus !== "MATCHED") return null;

    let airingStatus: AiringStatus | null = null;
    let created = 0;
    if (item.metadataProvider === "tmdb" && item.tmdbId) {
      const tmdb = await deps.getTmdb();
      if (!tmdb) throw new MetadataError("Add a TMDB API key in Settings → Metadata to check for new episodes.");
      const tvId = String(item.tmdbId);
      const { status, seasons } = await tmdb.tvStatus(tvId);
      airingStatus = status ? (TMDB_STATUS[status] ?? null) : null;
      const haveSpecials = item.seasons.some((s) => s.seasonNumber === 0);
      for (const n of seasons.filter((n) => n > 0 || haveSpecials)) {
        const episodes = await tmdb.season(tvId, n).catch((err: unknown) => {
          if (err instanceof MetadataError) return [];
          throw err;
        });
        if (episodes.length) created += await upsertSeason(item.id, n, episodes);
      }
    } else if (item.metadataProvider === "anilist" && item.anilistId) {
      const { status, schedule } = await deps.anilist.airing(String(item.anilistId));
      airingStatus = status ? (ANILIST_STATUS[status] ?? null) : null;
      if (schedule.length) {
        // AniList's schedule has air times only; keep titles we already have.
        const known = await prisma.episode.findMany({
          where: { season: { libraryItemId: item.id, seasonNumber: 1 } },
          select: { episodeNumber: true, title: true, overview: true, stillUrl: true },
        });
        const byNumber = new Map(known.map((e) => [e.episodeNumber, e]));
        created += await upsertSeason(
          item.id,
          1,
          schedule.map((s) => {
            const k = byNumber.get(s.episodeNumber);
            return { episodeNumber: s.episodeNumber, airDate: s.airDate, title: k?.title ?? null, overview: k?.overview ?? null, stillUrl: k?.stillUrl ?? null };
          }),
        );
      }
    } else {
      return null;
    }

    await prisma.libraryItem.update({ where: { id: item.id }, data: { airingStatus, episodesSyncedAt: new Date() } });
    return { airingStatus, created };
  }

  return { sync };
}

export type EpisodeSync = ReturnType<typeof createEpisodeSync>;
