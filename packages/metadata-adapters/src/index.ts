import type { PrismaClient } from "@hivelive/db";
import type { SecretBox } from "@hivelive/shared/node";
import { TmdbClient } from "./tmdb.js";

export * from "./types.js";
export { AniListClient, ANILIST_API_URL } from "./anilist.js";
export { TmdbClient, TMDB_API_URL, TMDB_IMAGE_URL } from "./tmdb.js";
export { decideMatch, normalizeTitle, scoreCandidate, titleSimilarity } from "./match.js";
export { createEnricher, NO_TMDB_KEY, type Enricher } from "./enrich.js";
export { createEpisodeSync, type AiringStatus, type EpisodeSync, type EpisodeSyncResult } from "./episodes.js";
export { OpenSubtitlesClient, OPENSUBTITLES_API_URL, rankSubtitles } from "./opensubtitles.js";
export {
  createSubtitleService,
  NO_OPENSUBTITLES_KEY,
  SUBTITLE_SETTING,
  trackView,
  type SubtitleService,
} from "./subtitle-service.js";

export const TMDB_KEY_SETTING = "tmdb.apiKey";

/** Provider endpoints, overridable for tests and local mocks. */
export function providerUrls(env: NodeJS.ProcessEnv = process.env) {
  return {
    tmdbApi: env.TMDB_API_URL || "https://api.themoviedb.org/3",
    tmdbImages: env.TMDB_IMAGE_URL || "https://image.tmdb.org/t/p",
    anilistApi: env.ANILIST_API_URL || "https://graphql.anilist.co",
    /** Spacing between AniList requests; only lowered for tests against the mock. */
    anilistMinIntervalMs: env.ANILIST_MIN_INTERVAL_MS ? Number(env.ANILIST_MIN_INTERVAL_MS) : 2_000,
    openSubtitlesApi: env.OPENSUBTITLES_API_URL || "https://api.opensubtitles.com/api/v1",
  };
}

/** Image hosts the cache may fetch from: the providers' CDNs (plus mock hosts in dev). */
export function allowedImageHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const urls = providerUrls(env);
  return [...new Set([new URL(urls.tmdbImages).host, "s4.anilist.co", ...(env.EXTRA_IMAGE_HOSTS?.split(",") ?? [])])]
    .map((h) => h.trim())
    .filter(Boolean);
}

/** Builds a TMDB client from the stored (encrypted) key, or null if none is set. */
export function tmdbFromSettings(prisma: PrismaClient, secrets: SecretBox, urls = providerUrls()) {
  return async (): Promise<TmdbClient | null> => {
    const row = await prisma.appSetting.findUnique({ where: { key: TMDB_KEY_SETTING } });
    if (!row?.valueEnc) return null;
    return new TmdbClient({ apiKey: secrets.decrypt(row.valueEnc), apiUrl: urls.tmdbApi, imageUrl: urls.tmdbImages });
  };
}
