import type { Redis } from "ioredis";
import type { PrismaClient } from "@hivelive/db";
import { MetadataError, type ProviderCandidate } from "@hivelive/metadata-adapters";
import type { DiscoverItem, DiscoverResponse, DiscoverRow } from "@hivelive/shared";
import { cachedImageUrl } from "./image-cache.js";
import type { MetadataService } from "./metadata-service.js";

const CACHE_TTL_SECONDS = 3600; // blueprint §10: trending is cached hourly
const HERO_SIZE = 5;

type ProviderRowId = "trending-movies" | "trending-tv" | "trending-anime";

const ROW_TITLES: Record<DiscoverRow["id"], string> = {
  "trending-movies": "Trending movies",
  "trending-tv": "Trending TV",
  "trending-anime": "Trending anime",
  "recently-added": "Recently added to your library",
};

type RowResult = { candidates: ProviderCandidate[]; error: string | null; needsTmdbKey: boolean };

/** Discover page rows (blueprint §10): provider trending lists plus the library's newest titles. */
export class DiscoverService {
  constructor(private readonly deps: { prisma: PrismaClient; redis: Redis; metadata: MetadataService }) {}

  private async fetchRow(id: ProviderRowId): Promise<RowResult> {
    const { metadata } = this.deps;
    if (id === "trending-anime") return { candidates: await metadata.anilist.trending(), error: null, needsTmdbKey: false };
    const tmdb = await metadata.getTmdb();
    if (!tmdb) return { candidates: [], error: null, needsTmdbKey: true };
    return { candidates: await tmdb.trending(id === "trending-movies" ? "MOVIE" : "TV"), error: null, needsTmdbKey: false };
  }

  /** One provider row, from the hourly cache when possible. Failures are reported, not cached. */
  private async row(id: ProviderRowId, keyVersion: string): Promise<RowResult> {
    const cacheKey = `hl:discover:${id}:${id === "trending-anime" ? "anilist" : keyVersion}`;
    const hit = await this.deps.redis.get(cacheKey);
    if (hit) return JSON.parse(hit) as RowResult;
    try {
      const result = await this.fetchRow(id);
      if (!result.needsTmdbKey) await this.deps.redis.set(cacheKey, JSON.stringify(result), "EX", CACHE_TTL_SECONDS);
      return result;
    } catch (err) {
      if (!(err instanceof MetadataError)) throw err;
      return { candidates: [], error: err.message, needsTmdbKey: false };
    }
  }

  /** Maps provider ids to library items we already have (TMDB movie and TV ids can collide, so match on type too). */
  private async libraryLookup(candidates: ProviderCandidate[]) {
    const ids = (provider: string, type?: string) =>
      candidates.filter((c) => c.provider === provider && (!type || c.type === type)).map((c) => Number(c.externalId));
    const items = await this.deps.prisma.libraryItem.findMany({
      where: {
        files: { some: {} },
        OR: [
          { type: "MOVIE", tmdbId: { in: ids("tmdb", "MOVIE") } },
          { type: "TV", tmdbId: { in: ids("tmdb", "TV") } },
          { anilistId: { in: ids("anilist") } },
        ],
      },
      select: { id: true, type: true, tmdbId: true, anilistId: true },
    });
    const map = new Map<string, string>();
    for (const i of items) {
      if (i.tmdbId !== null) map.set(`tmdb:${i.type}:${i.tmdbId}`, i.id);
      if (i.anilistId !== null) map.set(`anilist:ANIME:${i.anilistId}`, i.id);
    }
    return map;
  }

  private toItem(c: ProviderCandidate, library: Map<string, string>): DiscoverItem {
    const key = `${c.provider}:${c.type}:${c.externalId}`;
    // Anime releases are usually named by romaji title; movies search best with the year.
    const romaji = c.provider === "anilist" ? c.altTitles[0] : undefined;
    const searchQuery = c.type === "MOVIE" && c.year ? `${c.title} ${c.year}` : (romaji ?? c.title);
    return {
      key,
      provider: c.provider,
      type: c.type,
      title: c.title,
      year: c.year,
      overview: c.overview,
      posterUrl: cachedImageUrl(c.posterUrl),
      backdropUrl: cachedImageUrl(c.backdropUrl),
      rating: c.rating,
      libraryItemId: library.get(key) ?? null,
      searchQuery,
    };
  }

  private async recentlyAdded(): Promise<DiscoverItem[]> {
    const items = await this.deps.prisma.libraryItem.findMany({
      where: { files: { some: {} } },
      orderBy: { addedAt: "desc" },
      take: 20,
    });
    return items.map((i) => ({
      key: `library:${i.id}`,
      provider: "library",
      type: i.type,
      title: i.title,
      year: i.year,
      overview: i.overview,
      posterUrl: cachedImageUrl(i.posterUrl),
      backdropUrl: cachedImageUrl(i.backdropUrl),
      rating: i.rating,
      libraryItemId: i.id,
      searchQuery: i.title,
    }));
  }

  async get(): Promise<DiscoverResponse> {
    const keyVersion = await this.deps.metadata.tmdbKeyVersion();
    const ids: ProviderRowId[] = ["trending-movies", "trending-tv", "trending-anime"];
    const results = await Promise.all(ids.map((id) => this.row(id, keyVersion)));
    const library = await this.libraryLookup(results.flatMap((r) => r.candidates));

    const rows: DiscoverRow[] = ids.map((id, i) => ({
      id,
      title: ROW_TITLES[id],
      items: results[i]!.candidates.map((c) => this.toItem(c, library)),
      error: results[i]!.error,
      needsTmdbKey: results[i]!.needsTmdbKey,
    }));
    const recent = await this.recentlyAdded();
    if (recent.length) {
      rows.unshift({ id: "recently-added", title: ROW_TITLES["recently-added"], items: recent, error: null, needsTmdbKey: false });
    }

    // Hero: alternate between the trending rows, only titles with a backdrop.
    const pools = rows.filter((r) => r.id !== "recently-added").map((r) => r.items.filter((x) => x.backdropUrl));
    const hero: DiscoverItem[] = [];
    for (let i = 0; hero.length < HERO_SIZE && pools.some((p) => p[i]); i++) {
      for (const pool of pools) if (pool[i] && hero.length < HERO_SIZE) hero.push(pool[i]!);
    }
    return { hero, rows };
  }
}
