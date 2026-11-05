import type { Redis } from "ioredis";
import type { MediaType, PrismaClient } from "@hivelive/db";
import { MetadataError, type ProviderCandidate } from "@hivelive/metadata-adapters";
import type { DiscoverItem, DiscoverResponse, DiscoverRow, RecommendedResponse } from "@hivelive/shared";
import { cachedImageUrl } from "./image-cache.js";
import type { MetadataService } from "./metadata-service.js";

const CACHE_TTL_SECONDS = 3600; // blueprint §10: trending is cached hourly
/** Recommendations and genre lists change slowly. */
const RECS_TTL_SECONDS = 24 * 3600;
const HERO_SIZE = 5;
/** "Because you watched X" rows, from your most recent finished titles (blueprint §10 uses the last 5). */
const BECAUSE_TITLES = 5;
const MAX_BECAUSE_ROWS = 3;
const MAX_GENRE_ROWS = 2;
/** A row with fewer new titles than this (after removing what you have) isn't worth showing. */
const MIN_ROW_ITEMS = 3;
/** How many places a title matching your genres can move up a trending row. */
const MAX_BOOST = 5;

type ProviderRowId = "trending-movies" | "trending-tv" | "trending-anime";

const ROW_TITLES: Record<ProviderRowId | "recently-added", string> = {
  "trending-movies": "Trending movies",
  "trending-tv": "Trending TV",
  "trending-anime": "Trending anime",
  "recently-added": "Recently added to your library",
};

type RowResult = { candidates: ProviderCandidate[]; error: string | null; needsTmdbKey: boolean };

/** A library title we can ask a provider about. */
interface Seed {
  id: string;
  type: MediaType;
  title: string;
  provider: "tmdb" | "anilist";
  externalId: string;
  genres: string[];
}

const seedSelect = {
  id: true,
  type: true,
  title: true,
  tmdbId: true,
  anilistId: true,
  metadataProvider: true,
  matchStatus: true,
  genres: true,
} as const;

type SeedRow = { id: string; type: MediaType; title: string; tmdbId: number | null; anilistId: number | null; metadataProvider: string | null; matchStatus: string; genres: string[] };

function toSeed(i: SeedRow): Seed | null {
  if (i.matchStatus !== "MATCHED") return null;
  if (i.metadataProvider === "tmdb" && i.tmdbId) return { id: i.id, type: i.type, title: i.title, provider: "tmdb", externalId: String(i.tmdbId), genres: i.genres };
  if (i.metadataProvider === "anilist" && i.anilistId) return { id: i.id, type: i.type, title: i.title, provider: "anilist", externalId: String(i.anilistId), genres: i.genres };
  return null;
}

const keyOf = (c: Pick<ProviderCandidate, "provider" | "type" | "externalId">) => `${c.provider}:${c.type}:${c.externalId}`;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Discover page rows (blueprint §10): provider trending lists, the library's newest titles, and personal rows.
 * Deliberately simple and explainable: "Because you watched X" uses the provider's recommendations for your
 * last few finished titles, and genre affinity (from favorites and what you've watched) nudges trending
 * titles up and picks a genre row. Nothing leaves the server except the provider lookups it already makes.
 */
export class DiscoverService {
  constructor(private readonly deps: { prisma: PrismaClient; redis: Redis; metadata: MetadataService }) {}

  private async cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
    const hit = await this.deps.redis.get(key);
    if (hit) return JSON.parse(hit) as T;
    const value = await fn();
    await this.deps.redis.set(key, JSON.stringify(value), "EX", ttl);
    return value;
  }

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

  /** Provider keys of titles already in the library → library item id (TMDB movie and TV ids can collide, so the type is in the key). */
  private async libraryKeys(): Promise<Map<string, string>> {
    const items = await this.deps.prisma.libraryItem.findMany({
      where: { files: { some: {} }, OR: [{ tmdbId: { not: null } }, { anilistId: { not: null } }] },
      select: { id: true, type: true, tmdbId: true, anilistId: true },
    });
    const map = new Map<string, string>();
    for (const i of items) {
      // TMDB lists anime as TV.
      if (i.tmdbId !== null) map.set(`tmdb:${i.type === "MOVIE" ? "MOVIE" : "TV"}:${i.tmdbId}`, i.id);
      if (i.anilistId !== null) map.set(`anilist:ANIME:${i.anilistId}`, i.id);
    }
    return map;
  }

  private toItem(c: ProviderCandidate, library: Map<string, string>): DiscoverItem {
    const key = keyOf(c);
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

  // ---- your taste ----

  /** Titles you finished, most recent first (a show counts once you've finished an episode). */
  private async watchedTitles(userId: string, limit: number): Promise<Seed[]> {
    const rows = await this.deps.prisma.watchProgress.findMany({
      where: { userId, watched: true },
      orderBy: [{ watchedAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }],
      take: 500,
      select: { libraryItem: { select: seedSelect }, episode: { select: { season: { select: { libraryItem: { select: seedSelect } } } } } },
    });
    const seen = new Set<string>();
    const out: Seed[] = [];
    for (const r of rows) {
      const item = r.libraryItem ?? r.episode?.season.libraryItem;
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      const seed = toSeed(item);
      if (seed) out.push(seed);
      if (out.length >= limit) break;
    }
    return out;
  }

  /**
   * Genre affinity (blueprint §10): favorites count double, finished titles once. Each genre remembers which
   * kind of title it came from most, so a genre row can ask the right provider.
   */
  private async affinity(userId: string): Promise<Map<string, { weight: number; types: Partial<Record<MediaType, number>> }>> {
    const [watched, favorites] = await Promise.all([
      this.watchedTitles(userId, 50),
      this.deps.prisma.favorite.findMany({ where: { userId }, select: { libraryItem: { select: seedSelect } } }),
    ]);
    const out = new Map<string, { weight: number; types: Partial<Record<MediaType, number>> }>();
    const add = (genres: string[], type: MediaType, weight: number) => {
      for (const g of genres) {
        const e = out.get(g) ?? { weight: 0, types: {} };
        e.weight += weight;
        e.types[type] = (e.types[type] ?? 0) + weight;
        out.set(g, e);
      }
    };
    for (const w of watched) add(w.genres, w.type, 1);
    for (const f of favorites) add(f.libraryItem.genres, f.libraryItem.type, 2);
    return out;
  }

  /** Moves titles that share your genres up a trending row, by at most MAX_BOOST places. */
  private boost(candidates: ProviderCandidate[], affinity: Map<string, { weight: number }>): ProviderCandidate[] {
    if (affinity.size === 0) return candidates;
    const top = Math.max(...[...affinity.values()].map((a) => a.weight));
    const score = (c: ProviderCandidate) => Math.min(1, (c.genres ?? []).reduce((s, g) => s + (affinity.get(g)?.weight ?? 0), 0) / top);
    return candidates
      .map((c, i) => ({ c, at: i - MAX_BOOST * score(c), i }))
      .sort((a, b) => a.at - b.at || a.i - b.i)
      .map((x) => x.c);
  }

  async get(userId: string): Promise<DiscoverResponse> {
    const keyVersion = await this.deps.metadata.tmdbKeyVersion();
    const ids: ProviderRowId[] = ["trending-movies", "trending-tv", "trending-anime"];
    const [results, library, affinity] = await Promise.all([
      Promise.all(ids.map((id) => this.row(id, keyVersion))),
      this.libraryKeys(),
      this.affinity(userId),
    ]);

    const rows: DiscoverRow[] = ids.map((id, i) => ({
      id,
      kind: "trending",
      title: ROW_TITLES[id],
      items: this.boost(results[i]!.candidates, affinity).map((c) => this.toItem(c, library)),
      error: results[i]!.error,
      needsTmdbKey: results[i]!.needsTmdbKey,
    }));
    const recent = await this.recentlyAdded();
    if (recent.length) {
      rows.unshift({ id: "recently-added", kind: "library", title: ROW_TITLES["recently-added"], items: recent, error: null, needsTmdbKey: false });
    }

    // Hero: alternate between the trending rows, only titles with a backdrop.
    const pools = rows.filter((r) => r.kind === "trending").map((r) => r.items.filter((x) => x.backdropUrl));
    const hero: DiscoverItem[] = [];
    for (let i = 0; hero.length < HERO_SIZE && pools.some((p) => p[i]); i++) {
      for (const pool of pools) if (pool[i] && hero.length < HERO_SIZE) hero.push(pool[i]!);
    }
    return { hero, rows };
  }

  // ---- personal rows (GET /discover/recommended) ----

  private async recommendationsFor(seed: Seed, keyVersion: string): Promise<ProviderCandidate[]> {
    const { metadata } = this.deps;
    if (seed.provider === "anilist") {
      return this.cached(`hl:recs:anilist:${seed.externalId}`, RECS_TTL_SECONDS, () => metadata.anilist.recommendations(seed.externalId));
    }
    const tmdb = await metadata.getTmdb();
    if (!tmdb) return [];
    const type = seed.type === "MOVIE" ? "MOVIE" : "TV";
    return this.cached(`hl:recs:tmdb:${keyVersion}:${type}:${seed.externalId}`, RECS_TTL_SECONDS, () => tmdb.recommendations(type, seed.externalId));
  }

  private async genreList(genre: string, type: MediaType, keyVersion: string): Promise<ProviderCandidate[]> {
    const { metadata } = this.deps;
    if (type === "ANIME") return this.cached(`hl:genre:anilist:${slug(genre)}`, RECS_TTL_SECONDS, () => metadata.anilist.byGenre(genre));
    const tmdb = await metadata.getTmdb();
    if (!tmdb) return [];
    const t = type === "MOVIE" ? "MOVIE" : "TV";
    return this.cached(`hl:genre:tmdb:${keyVersion}:${t}:${slug(genre)}`, RECS_TTL_SECONDS, () => tmdb.byGenre(t, genre));
  }

  /** "Because you watched X" and "Because you like <genre>" rows, without titles you already have. */
  async recommended(userId: string): Promise<RecommendedResponse> {
    const keyVersion = await this.deps.metadata.tmdbKeyVersion();
    const [seeds, affinity, library] = await Promise.all([this.watchedTitles(userId, BECAUSE_TITLES), this.affinity(userId), this.libraryKeys()]);
    // Each title appears once across all personal rows, and never if it's in the library.
    const shown = new Set(library.keys());
    const rows: DiscoverRow[] = [];
    const take = (candidates: ProviderCandidate[]) => {
      const fresh = candidates.filter((c) => !shown.has(keyOf(c)));
      if (fresh.length < MIN_ROW_ITEMS) return null;
      fresh.forEach((c) => shown.add(keyOf(c)));
      return fresh.map((c) => this.toItem(c, library));
    };
    const safely = async (fn: () => Promise<ProviderCandidate[]>) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof MetadataError) return []; // a provider hiccup just means one row fewer
        throw err;
      }
    };

    for (const seed of seeds) {
      if (rows.length >= MAX_BECAUSE_ROWS) break;
      const items = take(await safely(() => this.recommendationsFor(seed, keyVersion)));
      if (items) rows.push({ id: `because-${seed.id}`, kind: "because", title: `Because you watched ${seed.title}`, items, error: null, needsTmdbKey: false });
    }

    // Your top genres: at least one favorite or two finished titles' worth.
    const genres = [...affinity.entries()].filter(([, a]) => a.weight >= 2).sort((a, b) => b[1].weight - a[1].weight);
    let genreRows = 0;
    for (const [genre, a] of genres) {
      if (genreRows >= MAX_GENRE_ROWS) break;
      const type = (Object.entries(a.types) as Array<[MediaType, number]>).sort((x, y) => y[1] - x[1])[0]![0];
      const items = take(await safely(() => this.genreList(genre, type, keyVersion)));
      if (!items) continue;
      rows.push({ id: `genre-${slug(genre)}`, kind: "genre", title: `Because you like ${genre}`, items, error: null, needsTmdbKey: false });
      genreRows++;
    }
    return { rows };
  }
}
