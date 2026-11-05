import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DiscoverResponse } from "@hivelive/shared";
import { MOCK_TMDB_KEY, startMockMetadata } from "../../../scripts/mock-metadata.mjs";
import { createTestContext, type TestContext } from "./helpers.js";

let ctx: TestContext;
let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let member: { hl_session: string };

beforeAll(async () => {
  mock = await startMockMetadata();
  ctx = await createTestContext({
    env: { TMDB_API_URL: mock.tmdbApi, TMDB_IMAGE_URL: mock.tmdbImages, ANILIST_API_URL: mock.anilistApi, ANILIST_MIN_INTERVAL_MS: "0", },
  });
});
afterAll(async () => {
  await ctx.close();
  await mock.close();
});
beforeEach(async () => {
  await ctx.reset();
  member = await ctx.signIn("MEMBER");
});

const discover = async (): Promise<DiscoverResponse> =>
  (await ctx.app.inject({ method: "GET", url: "/api/v1/discover", cookies: member })).json();

async function saveTmdbKey() {
  const admin = await ctx.signIn("ADMIN");
  const res = await ctx.app.inject({ method: "PUT", url: "/api/v1/settings/metadata", cookies: admin, payload: { tmdbApiKey: MOCK_TMDB_KEY } });
  expect(res.statusCode).toBe(200);
}

describe("discover", () => {
  it("shows trending anime without a TMDB key, and asks for one for movies and TV", async () => {
    const { rows, hero } = await discover();
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId["trending-movies"]).toMatchObject({ needsTmdbKey: true, items: [] });
    expect(byId["trending-tv"]).toMatchObject({ needsTmdbKey: true, items: [] });
    expect(byId["trending-anime"]?.items.length).toBeGreaterThan(1);
    // Anime is searched by romaji title, since that's how releases are usually named.
    expect(byId["trending-anime"]?.items[0]).toMatchObject({ title: "Frieren: Beyond Journey's End", searchQuery: "Sousou no Frieren" });
    expect(byId["recently-added"]).toBeUndefined(); // empty library
    expect(hero).toEqual([]); // mock anime have no banners
  });

  it("shows trending movies and TV once a key is saved, with a hero and cached images", async () => {
    await saveTmdbKey();
    const { rows, hero } = await discover();
    const movies = rows.find((r) => r.id === "trending-movies")!;
    expect(movies.needsTmdbKey).toBe(false);
    expect(movies.items[0]).toMatchObject({ provider: "tmdb", type: "MOVIE", rating: 7.4, libraryItemId: null });
    expect(movies.items[0]?.posterUrl).toMatch(/^\/api\/v1\/images\?u=/);
    expect(movies.items.find((i) => i.title === "Sintel")?.searchQuery).toBe("Sintel 2010");

    expect(hero.length).toBe(5);
    expect(hero.map((h) => h.type)).toEqual(["MOVIE", "TV", "MOVIE", "TV", "MOVIE"]);
  });

  it("caches trending lists for an hour", async () => {
    await saveTmdbKey();
    await discover();
    const before = mock.requests;
    await discover();
    expect(mock.requests).toBe(before);
  });

  it("marks titles already in the library and lists recent additions", async () => {
    await saveTmdbKey();
    const sintel = await ctx.prisma.libraryItem.create({
      data: {
        type: "MOVIE",
        title: "Sintel",
        year: 2010,
        tmdbId: 45745,
        files: { create: { path: join(tmpdir(), "hl-discover-sintel.mkv"), sizeBytes: 1n, container: "mkv" } },
      },
    });
    // A TV show with the same numeric id must not be confused with the movie.
    await ctx.prisma.libraryItem.create({
      data: { type: "TV", title: "Other", tmdbId: 10331, files: { create: { path: join(tmpdir(), "hl-discover-tv.mkv"), sizeBytes: 1n, container: "mkv" } } },
    });

    const { rows } = await discover();
    expect(rows[0]?.id).toBe("recently-added");
    expect(rows[0]?.items.map((i) => i.title)).toEqual(["Other", "Sintel"]);

    const movies = rows.find((r) => r.id === "trending-movies")!.items;
    expect(movies.find((i) => i.title === "Sintel")?.libraryItemId).toBe(sintel.id);
    expect(movies.find((i) => i.key === "tmdb:MOVIE:10331")?.libraryItemId).toBeNull();
  });

  it("reports a provider outage on its row only", async () => {
    await saveTmdbKey();
    // Clear only the discover cache (flushing everything would also sign the member out).
    const keys = await ctx.redis.keys("hl:discover:*");
    if (keys.length) await ctx.redis.del(...keys);
    await mock.close();
    try {
      const { rows } = await discover();
      expect(rows.find((r) => r.id === "trending-movies")?.error).toMatch(/Couldn't reach TMDB/);
      expect(rows.find((r) => r.id === "trending-anime")?.error).toMatch(/Couldn't reach AniList/);
    } finally {
      mock = await startMockMetadata({ port: Number(new URL(mock.tmdbApi).port) });
    }
  });

  it("requires sign-in", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/discover" })).statusCode).toBe(401);
  });
});
