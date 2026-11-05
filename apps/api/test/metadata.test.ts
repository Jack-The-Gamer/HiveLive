import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QUEUES, type LibraryItemDetail, type LibraryItemSummary, type MetadataCandidate } from "@hivelive/shared";
import { MOCK_TMDB_KEY, startMockMetadata } from "../../../scripts/mock-metadata.mjs";
import { createTestContext, type TestContext } from "./helpers.js";

let ctx: TestContext;
let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let admin: { hl_session: string };
let queue: Queue;

beforeAll(async () => {
  mock = await startMockMetadata();
  ctx = await createTestContext({
    env: {
      TMDB_API_URL: mock.tmdbApi,
      TMDB_IMAGE_URL: mock.tmdbImages,
      ANILIST_API_URL: mock.anilistApi, ANILIST_MIN_INTERVAL_MS: "0",
    },
  });
  queue = new Queue(QUEUES.enrichMetadata, { connection: ctx.redis });
});
afterAll(async () => {
  await queue.close();
  await ctx.close();
  await mock.close();
  rmSync(join(tmpdir(), "hivelive-test-cache"), { recursive: true, force: true });
});
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});

const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookies = admin) =>
  ctx.app.inject({ method, url, payload, cookies });
const saveKey = (key = MOCK_TMDB_KEY) => req("PUT", "/api/v1/settings/metadata", { tmdbApiKey: key });

async function libraryItem(type: "MOVIE" | "TV", title: string, year: number | null = null) {
  return ctx.prisma.libraryItem.create({
    data: {
      type,
      title,
      year,
      files: { create: { path: join(tmpdir(), `hl-${title}-${type}.mkv`), sizeBytes: 1n, container: "mkv" } },
    },
  });
}

describe("metadata settings", () => {
  it("tests the TMDB key before saving, stores it encrypted, and queues unmatched titles", async () => {
    const bad = await saveKey("definitely-not-a-valid-key");
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatchObject({ code: "TMDB_KEY_INVALID" });

    const pending = await libraryItem("MOVIE", "Sintel", 2010);
    const good = await saveKey();
    expect(good.json()).toMatchObject({ tmdb: { configured: true }, queued: 1 });
    expect(good.body).not.toContain(MOCK_TMDB_KEY);

    const row = await ctx.prisma.appSetting.findUniqueOrThrow({ where: { key: "tmdb.apiKey" } });
    expect(row.valueEnc).toMatch(/^v1\./);
    expect((await queue.getJobs(["waiting"])).map((j) => j.data)).toContainEqual({ libraryItemId: pending.id });

    const removed = await req("DELETE", "/api/v1/settings/metadata");
    expect(removed.statusCode).toBe(204);
    expect((await req("GET", "/api/v1/settings/metadata")).json().tmdb.configured).toBe(false);
  });

  it("is admin-only", async () => {
    const member = await ctx.signIn("MEMBER");
    expect((await req("GET", "/api/v1/settings/metadata", undefined, member)).statusCode).toBe(403);
  });
});

describe("fix match", () => {
  it("needs a TMDB key for movies and TV", async () => {
    const item = await libraryItem("TV", "The Office");
    const res = await req("GET", `/api/v1/library/${item.id}/match`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("NO_TMDB_KEY");
  });

  it("lists candidates and applies the chosen one", async () => {
    await saveKey();
    const item = await libraryItem("TV", "The Office");

    const candidates: MetadataCandidate[] = (await req("GET", `/api/v1/library/${item.id}/match`)).json();
    expect(candidates.map((c) => [c.externalId, c.year])).toEqual([
      ["2316", 2005],
      ["2996", 2001],
    ]);
    expect(candidates[0]?.posterUrl).toMatch(/^\/api\/v1\/images\?u=/);

    const custom: MetadataCandidate[] = (await req("GET", `/api/v1/library/${item.id}/match?q=pioneer`)).json();
    expect(custom.map((c) => c.title)).toEqual(["Pioneer One"]);

    const applied = await req("POST", `/api/v1/library/${item.id}/match`, { provider: "tmdb", externalId: "2996" });
    const detail: LibraryItemDetail = applied.json();
    expect(detail).toMatchObject({
      matchStatus: "MATCHED",
      year: 2001,
      genres: ["Comedy"],
      rating: 6.8,
      metadataProvider: "tmdb",
      externalUrl: "https://www.themoviedb.org/tv/2996",
    });
    expect(detail.cast[0]?.photoUrl).toMatch(/^\/api\/v1\/images\?u=/);
    expect(detail.backdropUrl).toContain(encodeURIComponent(`${mock.tmdbImages}/w1280/backdrop-2996.png`));

    const list: LibraryItemSummary[] = (await req("GET", "/api/v1/library")).json();
    expect(list[0]).toMatchObject({ matchStatus: "MATCHED", rating: 6.8 });
  });

  it("queues a refresh", async () => {
    const item = await libraryItem("MOVIE", "Sintel", 2010);
    expect((await req("POST", `/api/v1/library/${item.id}/refresh`)).statusCode).toBe(202);
    expect((await queue.getJobs(["waiting"])).map((j) => j.data)).toContainEqual({ libraryItemId: item.id });
    expect((await req("POST", "/api/v1/library/nope/refresh")).statusCode).toBe(404);
  });
});

describe("image cache", () => {
  const poster = () => `${mock.tmdbImages}/w342/poster-45745.png`;
  const image = (u: string, signedIn = true) =>
    ctx.app.inject({ method: "GET", url: `/api/v1/images?u=${encodeURIComponent(u)}`, cookies: signedIn ? admin : {} });

  it("fetches provider images once, then serves them from disk", async () => {
    const first = await image(poster());
    expect(first.statusCode).toBe(200);
    expect(first.headers["content-type"]).toBe("image/png");
    expect(first.headers["cache-control"]).toContain("immutable");
    expect(first.rawPayload.subarray(1, 4).toString()).toBe("PNG");

    const before = mock.requests;
    const second = await image(poster());
    expect(second.rawPayload.equals(first.rawPayload)).toBe(true);
    expect(mock.requests).toBe(before);
  });

  it("only fetches from provider hosts, and only for signed-in users", async () => {
    expect((await image("http://169.254.169.254/latest/meta-data")).statusCode).toBe(400);
    expect((await image("file:///etc/passwd")).statusCode).toBe(400);
    expect((await image(poster(), false)).statusCode).toBe(401);
  });
});
