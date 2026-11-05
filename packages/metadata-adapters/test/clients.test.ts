import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_TMDB_KEY, startMockMetadata } from "../../../scripts/mock-metadata.mjs";
import { AniListClient, decideMatch, MetadataError, normalizeTitle, TmdbClient, titleSimilarity } from "../src/index.js";
import type { ProviderCandidate } from "../src/index.js";

let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let tmdb: TmdbClient;

beforeAll(async () => {
  mock = await startMockMetadata();
  tmdb = new TmdbClient({ apiKey: MOCK_TMDB_KEY, apiUrl: mock.tmdbApi, imageUrl: mock.tmdbImages });
});
afterAll(() => mock.close());

describe("TmdbClient", () => {
  it("searches movies with a year, and falls back to no year", async () => {
    const withYear = await tmdb.search("MOVIE", "Night of the Living Dead", 1968);
    expect(withYear.map((c) => [c.externalId, c.year])).toEqual([["10331", 1968]]);
    expect(withYear[0]?.posterUrl).toBe(`${mock.tmdbImages}/w342/poster-10331.png`);

    const offByOne = await tmdb.search("MOVIE", "Sintel", 2011);
    expect(offByOne.map((c) => c.externalId)).toEqual(["45745"]);
  });

  it("loads movie details with genres, rating, runtime and cast", async () => {
    const d = await tmdb.details("MOVIE", "45745");
    expect(d).toMatchObject({
      title: "Sintel",
      year: 2010,
      genres: ["Animation", "Fantasy"],
      rating: 7.4,
      runtimeMins: 15,
      backdropUrl: `${mock.tmdbImages}/w1280/backdrop-45745.png`,
    });
    expect(d.cast[0]).toEqual({ name: "Mock Actor 1", character: "Character 1", photoUrl: `${mock.tmdbImages}/w185/profile-45745-0.png` });
  });

  it("loads TV seasons", async () => {
    const eps = await tmdb.season("31911", 1);
    expect(eps).toHaveLength(6);
    expect(eps[0]).toMatchObject({ episodeNumber: 1, title: "Mock Episode 1" });
    expect(eps[0]?.airDate).toBeInstanceOf(Date);
  });

  it("accepts v4 read-access tokens as a bearer header", async () => {
    const mock4 = await startMockMetadata({ apiKey: "eyJhbGciOiJIUzI1NiJ9.mock.token" });
    try {
      await new TmdbClient({ apiKey: "eyJhbGciOiJIUzI1NiJ9.mock.token", apiUrl: mock4.tmdbApi }).test();
    } finally {
      await mock4.close();
    }
  });

  it("explains a bad key", async () => {
    const bad = new TmdbClient({ apiKey: "wrong-key-wrong-key", apiUrl: mock.tmdbApi });
    await expect(bad.test()).rejects.toBeInstanceOf(MetadataError);
    await expect(bad.test()).rejects.toThrow(/rejected the API key/);
  });
});

describe("trending", () => {
  it("lists trending movies and TV with backdrops and ratings", async () => {
    const movies = await tmdb.trending("MOVIE");
    expect(movies.length).toBeGreaterThan(2);
    expect(movies[0]).toMatchObject({ type: "MOVIE", rating: 7.4 });
    expect(movies[0]?.backdropUrl).toMatch(/\/w1280\/backdrop-/);
    expect((await tmdb.trending("TV")).every((c) => c.type === "TV")).toBe(true);
  });

  it("lists trending anime", async () => {
    const anime = await new AniListClient(mock.anilistApi, 0).trending();
    expect(anime.length).toBeGreaterThan(1);
    expect(anime.every((a) => a.type === "ANIME")).toBe(true);
  });
});

describe("AniListClient", () => {
  const anilist = () => new AniListClient(mock.anilistApi, 0);

  it("finds anime by romaji title and strips HTML from descriptions", async () => {
    const [c] = await anilist().search("Sousou no Frieren");
    expect(c).toMatchObject({ provider: "anilist", externalId: "154587", year: 2023, type: "ANIME" });
    expect(c?.altTitles).toContain("Sousou no Frieren");
    expect(c?.overview).not.toContain("<br>");
  });

  it("loads details and reports unknown ids", async () => {
    const d = await anilist().details("154587");
    expect(d).toMatchObject({ title: "Frieren: Beyond Journey's End", rating: 9.1, runtimeMins: 24 });
    expect(d.cast[0]).toMatchObject({ name: "Mock Voice Actor", character: "Mock Character" });
    await expect(anilist().details("1")).rejects.toThrow(/doesn't know that title/);
  });
});

describe("matching", () => {
  const c = (title: string, year: number | null, popularity = 1, altTitles: string[] = []): ProviderCandidate => ({
    provider: "tmdb",
    externalId: `${title}-${year}`,
    type: "MOVIE",
    title,
    originalTitle: null,
    altTitles,
    year,
    overview: null,
    posterUrl: null,
    backdropUrl: null,
    rating: null,
    popularity,
  });

  it("normalizes titles", () => {
    expect(normalizeTitle("The Office (US)")).toBe("office us");
    expect(normalizeTitle("Amélie")).toBe("amelie");
    expect(titleSimilarity("Frieren Beyond Journeys End", "Frieren: Beyond Journey's End")).toBe(1);
  });

  it("auto-matches when title and year agree", () => {
    const d = decideMatch([c("Night of the Living Dead", 1990, 50), c("Night of the Living Dead", 1968, 10)], {
      title: "Night of the Living Dead",
      year: 1968,
    });
    expect(d.confident?.year).toBe(1968);
  });

  it("asks for review when it can't tell candidates apart", () => {
    const d = decideMatch([c("The Office", 2005, 200), c("The Office", 2001, 60)], { title: "The Office", year: null });
    expect(d.confident).toBeNull();
    expect(d.ranked[0]?.year).toBe(2005); // most popular first, as a hint
  });

  it("doesn't auto-match weak title matches", () => {
    expect(decideMatch([c("Night at the Museum", 2006)], { title: "Night of the Living Dead", year: null }).confident).toBeNull();
  });

  it("matches on alternate titles", () => {
    const d = decideMatch([c("Frieren: Beyond Journey's End", 2023, 1, ["Sousou no Frieren"])], {
      title: "Sousou no Frieren",
      year: null,
    });
    expect(d.confident).not.toBeNull();
  });
});
