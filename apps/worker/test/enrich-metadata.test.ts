import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "@hivelive/db";
import { testDatabaseUrl } from "@hivelive/runtime/testing";
import { AniListClient, createEnricher, NO_TMDB_KEY, TmdbClient } from "@hivelive/metadata-adapters";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { MOCK_TMDB_KEY, startMockMetadata } from "../../../scripts/mock-metadata.mjs";

loadWorkspaceEnv();
const prisma = createPrismaClient(testDatabaseUrl());

let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let hasKey = true;
let enricher: ReturnType<typeof createEnricher>;

beforeAll(async () => {
  mock = await startMockMetadata();
  const tmdb = new TmdbClient({ apiKey: MOCK_TMDB_KEY, apiUrl: mock.tmdbApi, imageUrl: mock.tmdbImages });
  enricher = createEnricher({
    prisma,
    getTmdb: async () => (hasKey ? tmdb : null),
    anilist: new AniListClient(mock.anilistApi, 0),
    log: { info() {}, warn() {} },
  });
});
afterAll(async () => {
  await mock.close();
  await prisma.$disconnect();
});
beforeEach(async () => {
  hasKey = true;
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "LibraryItem" CASCADE');
});

const item = (type: "MOVIE" | "TV" | "ANIME", title: string, year: number | null = null) =>
  prisma.libraryItem.create({ data: { type, title, year } });
const reload = (id: string) => prisma.libraryItem.findUniqueOrThrow({ where: { id } });

describe("enrich-metadata", () => {
  it("auto-matches a movie when title and year agree, and fills in the details", async () => {
    const { id } = await item("MOVIE", "Night of the Living Dead", 1968);
    await enricher.enrich(id);
    const m = await reload(id);
    expect(m).toMatchObject({
      matchStatus: "MATCHED",
      metadataProvider: "tmdb",
      tmdbId: 10331,
      year: 1968,
      genres: ["Horror"],
      rating: 7.4,
      runtimeMins: 96,
      metadataNote: null,
    });
    expect(m.posterUrl).toBe(`${mock.tmdbImages}/w500/poster-10331.png`);
    expect(m.cast).toHaveLength(3);
  });

  it("uses the canonical title from TMDB", async () => {
    const { id } = await item("MOVIE", "Nosferatu", 1922);
    await enricher.enrich(id);
    expect(await reload(id)).toMatchObject({ title: "Nosferatu", originalTitle: "Nosferatu, eine Symphonie des Grauens" });
  });

  it("flags ambiguous titles for review instead of guessing", async () => {
    const { id } = await item("TV", "The Office");
    await enricher.enrich(id);
    const m = await reload(id);
    expect(m.matchStatus).toBe("NEEDS_REVIEW");
    expect(m.metadataNote).toMatch(/Pick the right one/);
    expect(m.tmdbId).toBeNull();

    const candidates = await enricher.search(id);
    expect(candidates.map((c) => c.year)).toEqual([2005, 2001]);
    await enricher.apply(id, "tmdb", "2996");
    expect(await reload(id)).toMatchObject({ matchStatus: "MATCHED", tmdbId: 2996, year: 2001 });
  });

  it("fills in episode titles for TV", async () => {
    const show = await item("TV", "Pioneer One", 2010);
    const season = await prisma.season.create({ data: { libraryItemId: show.id, seasonNumber: 1 } });
    await prisma.episode.createMany({ data: [1, 2].map((n) => ({ seasonId: season.id, episodeNumber: n })) });

    await enricher.enrich(show.id);
    const eps = await prisma.episode.findMany({ where: { seasonId: season.id }, orderBy: { episodeNumber: "asc" } });
    expect(eps.map((e) => e.title)).toEqual(["Mock Episode 1", "Mock Episode 2"]);
    expect(eps[0]?.stillUrl).toBe(`${mock.tmdbImages}/w300/still-31911-1-1.png`);
    expect(eps[0]?.airDate).toBeInstanceOf(Date);
  });

  it("looks anime up on AniList, with no key needed", async () => {
    hasKey = false;
    const { id } = await item("ANIME", "Sousou no Frieren");
    await enricher.enrich(id);
    expect(await reload(id)).toMatchObject({
      matchStatus: "MATCHED",
      metadataProvider: "anilist",
      anilistId: 154587,
      title: "Frieren: Beyond Journey's End",
      rating: 9.1,
    });
  });

  it("explains what's missing when there's no TMDB key or no match", async () => {
    hasKey = false;
    const noKey = await item("MOVIE", "Sintel", 2010);
    await enricher.enrich(noKey.id);
    expect(await reload(noKey.id)).toMatchObject({ matchStatus: "UNMATCHED", metadataNote: NO_TMDB_KEY });

    hasKey = true;
    const unknown = await item("MOVIE", "Completely Unknown Film", 1999);
    await enricher.enrich(unknown.id);
    expect((await reload(unknown.id)).metadataNote).toMatch(/No TMDB match/);
  });

  it("refreshes an already-matched item from the same source", async () => {
    const { id } = await item("MOVIE", "Sintel", 2010);
    await enricher.enrich(id);
    await prisma.libraryItem.update({ where: { id }, data: { overview: "stale" } });
    await enricher.enrich(id);
    expect((await reload(id)).overview).toMatch(/Mock data/);
  });
});
