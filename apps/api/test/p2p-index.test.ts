import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { rememberBadPlay, replacePeerEntries, trimStoredEntries } from "@hivelive/db";
import { buildP2pEntries } from "@hivelive/shared";
import { sealP2pEntry } from "@hivelive/shared/node";
import { createTestContext, type TestContext } from "./helpers.js";

const hash = "ab".repeat(20);
const peerId = "cd".repeat(16);

const [draft] = buildP2pEntries([
  {
    infoHash: hash,
    title: "Night of the Living Dead",
    year: 1968,
    mediaType: "movie",
    tmdbId: 10331,
    sizeBytes: 700_000_000,
    quality: "1080p",
    language: "en",
    season: null,
    episode: null,
    episodeTitle: null,
  },
]);

describe("P2P index", () => {
  let ctx: TestContext;
  let admin: { hl_session: string };
  let member: { hl_session: string };

  beforeAll(async () => {
    ctx = await createTestContext();
  });
  afterAll(() => ctx.close());
  beforeEach(async () => {
    await ctx.reset();
    admin = await ctx.signIn("ADMIN", "admin");
    member = await ctx.signIn("MEMBER", "member");
  });

  it("shows other people's listings only after this HiveLive opts in", async () => {
    await replacePeerEntries(ctx.prisma, peerId, [{ ...sealP2pEntry(draft!), seeding: true }]);

    const before = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/search?q=night%20of%20the%20living%20dead",
      cookies: member,
    });
    expect(before.json().results).toEqual([]);

    const saved = await ctx.app.inject({
      method: "PUT",
      url: "/api/v1/settings/p2p-index",
      cookies: admin,
      payload: { contribute: true },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ contribute: true });
    expect(saved.json().networkKey).toBeUndefined();

    const search = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/search?q=night%20of%20the%20living%20dead",
      cookies: member,
    });
    expect(search.json().results[0]).toMatchObject({
      indexerName: "P2P Library",
      quality: "1080p",
      infoHash: hash,
      seeders: 1,
      listedBy: 1,
    });
  });

  it("marks a release this install already found wrong, without hiding it", async () => {
    await replacePeerEntries(ctx.prisma, peerId, [{ ...sealP2pEntry(draft!), seeding: true }]);
    await rememberBadPlay(ctx.prisma, hash);
    await ctx.app.inject({
      method: "PUT",
      url: "/api/v1/settings/p2p-index",
      cookies: admin,
      payload: { contribute: true },
    });
    const search = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/search?q=night%20of%20the%20living%20dead",
      cookies: member,
    });
    expect(search.json().results[0]).toMatchObject({ infoHash: hash, sortLast: true });
  });

  it("drops the listings repeated longest ago once the store is past its cap", async () => {
    const older = "11".repeat(20);
    const newer = "22".repeat(20);
    const newest = "33".repeat(20);
    for (const [infoHash, minutes] of [
      [older, 30],
      [newer, 10],
      [newest, 1],
    ] as const) {
      await ctx.prisma.p2pEntry.create({
        data: { infoHash, title: infoHash, normalizedTitle: infoHash, mediaType: "movie", sizeBytes: 1n, metadataHash: infoHash },
      });
      await ctx.prisma.p2pAnnouncement.create({
        data: { infoHash, peerId, seeding: true, lastSeen: new Date(Date.now() - minutes * 60_000) },
      });
    }
    await trimStoredEntries(ctx.prisma, 2);
    const left = (await ctx.prisma.p2pEntry.findMany({ select: { infoHash: true } })).map((row) => row.infoHash).sort();
    expect(left).toEqual([newer, newest].sort());
  });
});
