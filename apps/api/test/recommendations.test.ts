import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DiscoverResponse, RecommendedResponse } from "@hivelive/shared";
import { MOCK_TMDB_KEY, startMockMetadata } from "../../../scripts/mock-metadata.mjs";
import { createTestContext, type TestContext } from "./helpers.js";

let ctx: TestContext;
let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let viewer: { hl_session: string };
let viewerId: string;

beforeAll(async () => {
  mock = await startMockMetadata();
  ctx = await createTestContext({
    env: { TMDB_API_URL: mock.tmdbApi, TMDB_IMAGE_URL: mock.tmdbImages, ANILIST_API_URL: mock.anilistApi, ANILIST_MIN_INTERVAL_MS: "0" },
  });
});
afterAll(async () => {
  await ctx.close();
  await mock.close();
});
beforeEach(async () => {
  await ctx.reset();
  const admin = await ctx.signIn("ADMIN");
  await ctx.app.inject({ method: "PUT", url: "/api/v1/settings/metadata", cookies: admin, payload: { tmdbApiKey: MOCK_TMDB_KEY } });
  viewer = await ctx.signIn("MEMBER", "viewer");
  viewerId = (await ctx.prisma.user.findUniqueOrThrow({ where: { username: "viewer" } })).id;
});

/** A matched movie in the library (with a file), as enrichment would leave it. */
async function libraryMovie(title: string, tmdbId: number, genres: string[]) {
  return ctx.prisma.libraryItem.create({
    data: {
      type: "MOVIE",
      title,
      tmdbId,
      genres,
      matchStatus: "MATCHED",
      metadataProvider: "tmdb",
      files: { create: { path: `/media/Movies/${title}.mp4`, sizeBytes: 1n, container: "mp4" } },
    },
  });
}

const recommended = async (cookies = viewer): Promise<RecommendedResponse> =>
  (await ctx.app.inject({ method: "GET", url: "/api/v1/discover/recommended", cookies })).json();
const titles = (r: RecommendedResponse) => r.rows.map((row) => [row.title, row.items.map((i) => i.title)]);

describe("recommendations", () => {
  it("has nothing to say before you've watched anything", async () => {
    expect(await recommended()).toEqual({ rows: [] });
  });

  it("recommends from what you finished and your favorite genres, without titles you already have", async () => {
    const sintel = await libraryMovie("Sintel", 45745, ["Animation", "Fantasy"]);
    const notld = await libraryMovie("Night of the Living Dead", 10331, ["Horror"]);
    await ctx.prisma.watchProgress.create({ data: { userId: viewerId, libraryItemId: sintel.id, watched: true, watchedAt: new Date() } });
    await ctx.prisma.favorite.create({ data: { userId: viewerId, libraryItemId: notld.id } });

    const res = await recommended();
    expect(titles(res)).toEqual([
      // TMDB's recommendations for Sintel, minus Night of the Living Dead (1968), which is in the library.
      ["Because you watched Sintel", ["Big Buck Bunny", "Night of the Living Dead", "Nosferatu"]],
      // A favorite counts double, so Horror is your top genre; titles already shown above aren't repeated.
      ["Because you like Horror", ["Carnival of Souls", "Dementia 13", "The Last Man on Earth"]],
    ]);
    expect(res.rows[0]).toMatchObject({ id: `because-${sintel.id}`, kind: "because" });
    expect(res.rows[0]!.items[1]).toMatchObject({ year: 1990, libraryItemId: null, searchQuery: "Night of the Living Dead 1990" });
    expect(res.rows[1]).toMatchObject({ id: "genre-horror", kind: "genre" });

    // Someone else's history is theirs.
    const other = await ctx.signIn("MEMBER", "other");
    expect(await recommended(other)).toEqual({ rows: [] });
  });

  it("nudges trending titles that match your genres up the row", async () => {
    const notld = await libraryMovie("Night of the Living Dead", 10331, ["Horror"]);
    const order = async (cookies: { hl_session: string }) =>
      ((await ctx.app.inject({ method: "GET", url: "/api/v1/discover", cookies })).json() as DiscoverResponse).rows
        .find((r) => r.id === "trending-movies")!
        .items.map((i) => i.title);
    const other = await ctx.signIn("MEMBER", "other");
    const plain = await order(other);
    expect(plain.slice(0, 4)).toEqual(["Night of the Living Dead", "Big Buck Bunny", "Sintel", "Nosferatu"]);

    await ctx.prisma.favorite.create({ data: { userId: viewerId, libraryItemId: notld.id } });
    const mine = await order(viewer);
    expect(mine).toHaveLength(plain.length); // same titles, different order
    expect(mine.indexOf("Nosferatu")).toBeLessThan(mine.indexOf("Big Buck Bunny"));
    expect(mine.indexOf("Carnival of Souls")).toBeLessThan(plain.indexOf("Carnival of Souls"));
    expect(await order(other)).toEqual(plain); // the cached list itself is untouched
  });

  it("skips a title the provider doesn't know instead of failing", async () => {
    const ghost = await libraryMovie("Ghost Movie", 999999, ["Horror"]);
    await ctx.prisma.watchProgress.create({ data: { userId: viewerId, libraryItemId: ghost.id, watched: true, watchedAt: new Date() } });
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/discover/recommended", cookies: viewer });
    expect(res.statusCode).toBe(200);
    expect((res.json() as RecommendedResponse).rows.every((r) => r.kind === "genre")).toBe(true);
  });
});
