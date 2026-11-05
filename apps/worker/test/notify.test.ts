import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "@hivelive/db";
import { AniListClient, createEpisodeSync, TmdbClient } from "@hivelive/metadata-adapters";
import type { ServerEvent } from "@hivelive/shared";
import { EVENTS_CHANNEL, loadWorkspaceEnv, SecretBox } from "@hivelive/shared/node";
import { MOCK_TMDB_KEY, startMockMetadata } from "../../../scripts/mock-metadata.mjs";
import { createNotifier } from "../src/processors/notify.js";

loadWorkspaceEnv();
const prisma = createPrismaClient(process.env.DATABASE_URL_TEST);
const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
redisUrl.pathname = "/15";
const redis = new Redis(redisUrl.toString());
const subscriber = new Redis(redisUrl.toString());
const secrets = new SecretBox(Buffer.alloc(32, 9));

let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let notifier: ReturnType<typeof createNotifier>;
const events: ServerEvent[] = [];
const hooks: Array<{ headers: IncomingMessage["headers"]; body: string; path: string }> = [];
const hookServer = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    hooks.push({ headers: req.headers, body, path: req.url ?? "" });
    res.writeHead(req.url?.includes("broken") ? 500 : 204).end();
  });
});
let hookUrl: string;

beforeAll(async () => {
  mock = await startMockMetadata();
  const tmdb = new TmdbClient({ apiKey: MOCK_TMDB_KEY, apiUrl: mock.tmdbApi, imageUrl: mock.tmdbImages });
  const anilist = new AniListClient(mock.anilistApi, 0);
  notifier = createNotifier({
    prisma,
    redis,
    secrets,
    sync: createEpisodeSync({ prisma, getTmdb: async () => tmdb, anilist }),
    publicUrl: "https://hivelive.example",
    allowLocalhostWebhooks: true,
    log: { info() {}, warn() {} },
  });
  await subscriber.subscribe(EVENTS_CHANNEL);
  subscriber.on("message", (_c, m) => events.push(JSON.parse(m) as ServerEvent));
  await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
  hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await mock.close();
  hookServer.close();
  await Promise.all([prisma.$disconnect(), redis.quit(), subscriber.quit()]);
});
beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "LibraryItem", "User" CASCADE');
  events.length = 0;
  hooks.length = 0;
});

/** Pioneer One, matched to the mock TMDB: season 1 is old, season 2 is airing (episode 2 airs today). */
async function seedFollowedShow(followedAt = new Date(Date.now() - 30 * 86_400_000)) {
  const user = await prisma.user.create({ data: { username: `u${Math.random().toString(36).slice(2, 8)}`, passwordHash: "x" } });
  const item = await prisma.libraryItem.create({
    data: { type: "TV", title: "Pioneer One", matchStatus: "MATCHED", metadataProvider: "tmdb", tmdbId: 31911 },
  });
  await prisma.notificationRule.create({ data: { userId: user.id, libraryItemId: item.id, createdAt: followedAt } });
  return { user, item };
}

const waitFor = async (cond: () => boolean) => {
  for (let i = 0; i < 50 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe("new-episode notifications", () => {
  it("syncs the episode list and tells followers what aired since they followed", async () => {
    const { user, item } = await seedFollowedShow();
    const result = await notifier.check();
    expect(result).toEqual({ shows: 1, sent: 2 }); // S02E01 (a week ago) and S02E02 (today); E03 airs next week

    const synced = await prisma.libraryItem.findUniqueOrThrow({ where: { id: item.id }, include: { seasons: { include: { episodes: true } } } });
    expect(synced.airingStatus).toBe("airing");
    expect(synced.seasons.map((s) => [s.seasonNumber, s.episodes.length]).sort()).toEqual([[1, 6], [2, 3]]);

    const notes = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { title: "asc" } });
    expect(notes.map((n) => [n.kind, n.title, n.body])).toEqual([
      ["episode-aired", "Pioneer One S02E01 is out", "Mock Episode 1"],
      ["episode-aired", "Pioneer One S02E02 is out", "Mock Episode 2"],
    ]);
    await waitFor(() => events.length >= 2);
    expect(events[0]).toMatchObject({
      type: "notification:new",
      userId: user.id,
      notification: { kind: "episode-aired", read: false, link: { kind: "search", q: expect.stringMatching(/^Pioneer One S02E0[12]$/) } },
    });

    // Running again doesn't repeat them.
    expect(await notifier.check()).toEqual({ shows: 1, sent: 0 });
  });

  it("only counts episodes from the day you followed", async () => {
    const { user } = await seedFollowedShow(new Date()); // followed today: only S02E02
    await notifier.check();
    expect((await prisma.notification.findMany({ where: { userId: user.id } })).map((n) => n.title)).toEqual(["Pioneer One S02E02 is out"]);
  });

  it("tells followers when an episode lands in the library, and posts to their webhook", async () => {
    const { user, item } = await seedFollowedShow(new Date());
    await prisma.notificationSettings.create({ data: { userId: user.id, webhookType: "ntfy", webhookUrlEnc: secrets.encrypt(`${hookUrl}/hivelive`) } });
    const season = await prisma.season.create({ data: { libraryItemId: item.id, seasonNumber: 1 } });
    const episode = await prisma.episode.create({ data: { seasonId: season.id, episodeNumber: 3, title: "The Third" } });
    const file = await prisma.mediaFile.create({
      data: { path: "/media/TV/Pioneer One/S01E03.mkv", sizeBytes: 1n, container: "mkv", libraryItemId: item.id, episodeId: episode.id },
    });

    expect(await notifier.episodesAdded([file.id])).toBe(1);
    expect(await notifier.episodesAdded([file.id])).toBe(0); // once only
    const [note] = await prisma.notification.findMany({ where: { userId: user.id } });
    expect(note).toMatchObject({ kind: "episode-added", title: "Pioneer One S01E03 is ready to watch", body: "The Third" });

    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toMatchObject({ path: "/hivelive", body: "The Third" });
    expect(hooks[0]!.headers).toMatchObject({ title: "Pioneer One S01E03 is ready to watch", click: `https://hivelive.example/watch/${file.id}` });
  });

  it("follows anime through AniList's airing schedule", async () => {
    const user = await prisma.user.create({ data: { username: "animefan", passwordHash: "x" } });
    const item = await prisma.libraryItem.create({
      data: { type: "ANIME", title: "Mock Anime Three", matchStatus: "MATCHED", metadataProvider: "anilist", anilistId: 900002 },
    });
    await prisma.notificationRule.create({ data: { userId: user.id, libraryItemId: item.id, createdAt: new Date(Date.now() - 10 * 86_400_000) } });
    expect(await notifier.check(item.id)).toEqual({ shows: 1, sent: 2 }); // episodes 2 and 3 aired within the last 10 days
    expect((await prisma.libraryItem.findUniqueOrThrow({ where: { id: item.id } })).airingStatus).toBe("airing");
    expect(await prisma.episode.count({ where: { season: { libraryItemId: item.id } } })).toBe(4);
  });

  it("keeps going when a webhook fails, and skips ended shows until they're due", async () => {
    const { user, item } = await seedFollowedShow();
    await prisma.notificationSettings.create({ data: { userId: user.id, webhookType: "discord", webhookUrlEnc: secrets.encrypt(`${hookUrl}/broken`) } });
    expect((await notifier.check()).sent).toBe(2);
    expect(hooks).toHaveLength(2);
    expect(JSON.parse(hooks[0]!.body)).toMatchObject({ username: "HiveLive", content: expect.stringContaining("**Pioneer One S02E0") });

    await prisma.libraryItem.update({ where: { id: item.id }, data: { airingStatus: "ended", episodesSyncedAt: new Date() } });
    expect(await notifier.check()).toEqual({ shows: 0, sent: 0 });
  });
});
