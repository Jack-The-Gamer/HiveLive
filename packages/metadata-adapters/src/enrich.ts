import type { LibraryItem, Prisma, PrismaClient } from "@hivelive/db";
import type { MetadataCandidate, MetadataProvider } from "@hivelive/shared";
import type { AniListClient } from "./anilist.js";
import { decideMatch } from "./match.js";
import type { TmdbClient } from "./tmdb.js";
import { MetadataError, type ProviderCandidate, type ProviderDetails } from "./types.js";

export const NO_TMDB_KEY = "Add a TMDB API key in Settings → Metadata to look up movies and TV shows.";

export interface EnricherDeps {
  prisma: PrismaClient;
  /** Null when no TMDB key is configured. */
  getTmdb: () => Promise<TmdbClient | null>;
  anilist: AniListClient;
  log?: Pick<Console, "info" | "warn">;
}

const toPublic = (c: ProviderCandidate & { score: number }): MetadataCandidate => ({
  provider: c.provider,
  externalId: c.externalId,
  type: c.type,
  title: c.title,
  originalTitle: c.originalTitle,
  year: c.year,
  overview: c.overview,
  posterUrl: c.posterUrl,
  score: Math.round(c.score * 100) / 100,
});

/** Looks up library items on TMDB/AniList and writes the metadata back (blueprint §9). */
export function createEnricher(deps: EnricherDeps) {
  const { prisma, anilist, log = console } = deps;

  async function tmdbOrThrow(): Promise<TmdbClient> {
    const tmdb = await deps.getTmdb();
    if (!tmdb) throw new MetadataError(NO_TMDB_KEY);
    return tmdb;
  }

  async function itemOr404(id: string): Promise<LibraryItem> {
    const item = await prisma.libraryItem.findUnique({ where: { id } });
    if (!item) throw new MetadataError("That title isn't in the library");
    return item;
  }

  async function rawCandidates(item: LibraryItem, title: string, year: number | null) {
    if (item.type === "ANIME") return anilist.search(title);
    return (await tmdbOrThrow()).search(item.type, title, year);
  }

  /** Ranked candidates for the "Fix match" picker. */
  async function search(itemId: string, override: { q?: string; year?: number } = {}): Promise<MetadataCandidate[]> {
    const item = await itemOr404(itemId);
    const title = override.q ?? item.title;
    const year = override.year ?? (override.q ? null : item.year);
    const { ranked } = decideMatch(await rawCandidates(item, title, year), { title, year });
    return ranked.map(toPublic);
  }

  async function fetchDetails(item: LibraryItem, provider: MetadataProvider, externalId: string): Promise<ProviderDetails> {
    if (provider === "anilist") return anilist.details(externalId);
    return (await tmdbOrThrow()).details(item.type === "MOVIE" ? "MOVIE" : "TV", externalId);
  }

  /** Episode titles, plots, air dates and stills for the seasons we have (TMDB TV only). */
  async function enrichEpisodes(item: LibraryItem, tmdbId: string): Promise<void> {
    const tmdb = await tmdbOrThrow();
    const seasons = await prisma.season.findMany({ where: { libraryItemId: item.id }, include: { episodes: true } });
    for (const season of seasons) {
      const remote = await tmdb.season(tmdbId, season.seasonNumber).catch((err: unknown) => {
        if (err instanceof MetadataError) return []; // season unknown to TMDB: keep what we have
        throw err;
      });
      const byNumber = new Map(remote.map((e) => [e.episodeNumber, e]));
      for (const ep of season.episodes) {
        const r = byNumber.get(ep.episodeNumber);
        if (!r) continue;
        await prisma.episode.update({
          where: { id: ep.id },
          data: { title: r.title, overview: r.overview, airDate: r.airDate, stillUrl: r.stillUrl },
        });
      }
    }
  }

  /** Applies a specific match (auto-picked, or chosen by an admin). */
  async function apply(itemId: string, provider: MetadataProvider, externalId: string): Promise<void> {
    const item = await itemOr404(itemId);
    const d = await fetchDetails(item, provider, externalId);
    if (provider === "tmdb" && item.type !== "MOVIE") await enrichEpisodes(item, d.externalId);

    const data: Prisma.LibraryItemUpdateInput = {
      title: d.title,
      originalTitle: d.originalTitle,
      year: d.year ?? item.year,
      overview: d.overview,
      tagline: d.tagline,
      posterUrl: d.posterUrl,
      backdropUrl: d.backdropUrl,
      genres: d.genres,
      rating: d.rating,
      runtimeMins: d.runtimeMins,
      cast: d.cast as unknown as Prisma.InputJsonValue,
      tmdbId: provider === "tmdb" ? Number(d.externalId) : item.tmdbId,
      anilistId: provider === "anilist" ? Number(d.externalId) : item.anilistId,
      metadataProvider: provider,
      matchStatus: "MATCHED",
      metadataNote: null,
      metadataUpdatedAt: new Date(),
    };
    await prisma.libraryItem.update({ where: { id: itemId }, data });
    log.info(`Matched "${item.title}" → ${provider}:${d.externalId} "${d.title}"`);
  }

  /**
   * Automatic lookup after organizing. Confident matches are applied; ambiguous ones are flagged
   * NEEDS_REVIEW for an admin; provider errors are recorded as a note and never throw.
   */
  async function enrich(itemId: string): Promise<void> {
    const item = await prisma.libraryItem.findUnique({ where: { id: itemId } });
    if (!item) return;
    try {
      // Already matched: refresh from the same source (e.g. new episodes got titles).
      if (item.matchStatus === "MATCHED" && item.metadataProvider) {
        const id = item.metadataProvider === "tmdb" ? item.tmdbId : item.anilistId;
        if (id !== null) return await apply(itemId, item.metadataProvider as MetadataProvider, String(id));
      }
      const query = { title: item.title, year: item.year };
      const decision = decideMatch(await rawCandidates(item, query.title, query.year), query);
      if (decision.confident) {
        await apply(itemId, decision.confident.provider, decision.confident.externalId);
        return;
      }
      const source = item.type === "ANIME" ? "AniList" : "TMDB";
      await prisma.libraryItem.update({
        where: { id: itemId },
        data: decision.ranked.length
          ? { matchStatus: "NEEDS_REVIEW", metadataNote: `Not sure which ${source} title this is. Pick the right one.` }
          : { matchStatus: "UNMATCHED", metadataNote: `No ${source} match for "${item.title}". Try searching another title.` },
      });
    } catch (err) {
      if (!(err instanceof MetadataError)) throw err;
      log.warn(`Metadata lookup for "${item.title}" failed: ${err.message}`);
      await prisma.libraryItem.update({ where: { id: itemId }, data: { metadataNote: err.message } });
    }
  }

  return { search, apply, enrich };
}

export type Enricher = ReturnType<typeof createEnricher>;
