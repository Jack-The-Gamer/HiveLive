import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { io as connect } from "socket.io-client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ContinueWatchingEntry, LibraryItemDetail, LibraryItemSummary, PlaybackInfo, ServerEvent } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";

const media = mkdtempSync(join(tmpdir(), "hivelive-watch-media-"));

let ctx: TestContext;
let admin: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext({ mediaRoot: media });
});
afterAll(async () => {
  await ctx.close();
  rmSync(media, { recursive: true, force: true });
});
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});

async function seedMovie(title = "Sintel") {
  const item = await ctx.prisma.libraryItem.create({
    data: {
      type: "MOVIE",
      title,
      files: { create: { path: join(media, "Movies", `${title}.mp4`), sizeBytes: 1000n, container: "mp4", durationSecs: 1000 } },
    },
    include: { files: true },
  });
  return { item, fileId: item.files[0]!.id };
}

/** S1E1–E3 downloaded, S1E4 aired but not downloaded, S1E5 not aired yet. */
async function seedShow() {
  const item = await ctx.prisma.libraryItem.create({ data: { type: "TV", title: "Severance" } });
  const season = await ctx.prisma.season.create({ data: { libraryItemId: item.id, seasonNumber: 1 } });
  const episodes: { id: string; fileId: string | null }[] = [];
  for (const n of [1, 2, 3, 4, 5]) {
    const airDate = n === 5 ? new Date(Date.now() + 30 * 86_400_000) : new Date("2022-02-18");
    const episode = await ctx.prisma.episode.create({ data: { seasonId: season.id, episodeNumber: n, title: `Episode ${n}`, airDate } });
    let fileId: string | null = null;
    if (n <= 3) {
      const file = await ctx.prisma.mediaFile.create({
        data: { path: join(media, "TV", `S01E0${n}.mkv`), sizeBytes: 1000n, container: "mkv", durationSecs: 3000, libraryItemId: item.id, episodeId: episode.id },
      });
      fileId = file.id;
    }
    episodes.push({ id: episode.id, fileId });
  }
  return { item, episodes };
}

const put = (url: string, payload: Record<string, unknown> = {}, cookies = admin) => ctx.app.inject({ method: "PUT", url, cookies, payload });
const get = <T>(url: string, cookies = admin) => ctx.app.inject({ method: "GET", url, cookies }).then((r) => r.json() as T);
const progress = (fileId: string, positionSecs: number, cookies = admin) =>
  put(`/api/v1/watch/files/${fileId}/progress`, { positionSecs }, cookies);

describe("watch progress", () => {
  it("remembers where you stopped a movie, and marks it watched near the end", async () => {
    const { item, fileId } = await seedMovie();
    const saved = await progress(fileId, 412.6);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ positionSecs: 413, durationSecs: 1000, watched: false });

    const info = await get<PlaybackInfo>(`/api/v1/library/files/${fileId}/playback`);
    expect(info.resume).toMatchObject({ positionSecs: 413, watched: false });
    const [summary] = await get<LibraryItemSummary[]>("/api/v1/library");
    expect(summary!.watch).toEqual({ status: "in-progress", progress: 0.413, unwatchedEpisodes: 0, favorite: false });
    expect(await get<ContinueWatchingEntry[]>("/api/v1/watch/continue-watching")).toEqual([
      expect.objectContaining({ item: expect.objectContaining({ id: item.id }), episode: null, fileId, kind: "resume", positionSecs: 413 }),
    ]);

    // Past 90%: watched, and no longer something to continue.
    expect((await progress(fileId, 950)).json()).toMatchObject({ watched: true });
    expect((await get<LibraryItemSummary[]>("/api/v1/library"))[0]!.watch.status).toBe("watched");
    expect(await get<ContinueWatchingEntry[]>("/api/v1/watch/continue-watching")).toEqual([]);
    // Rewatching keeps it watched.
    expect((await progress(fileId, 60)).json()).toMatchObject({ watched: true, positionSecs: 60 });
  });

  it("is per user", async () => {
    const { fileId } = await seedMovie();
    await progress(fileId, 400);
    await put(`/api/v1/watch/favorites/${(await ctx.prisma.libraryItem.findFirstOrThrow()).id}`);
    const member = await ctx.signIn("MEMBER");
    const [summary] = await get<LibraryItemSummary[]>("/api/v1/library", member);
    expect(summary!.watch).toEqual({ status: "unwatched", progress: null, unwatchedEpisodes: 0, favorite: false });
    expect((await get<PlaybackInfo>(`/api/v1/library/files/${fileId}/playback`, member)).resume).toBeNull();
    expect(await get<ContinueWatchingEntry[]>("/api/v1/watch/continue-watching", member)).toEqual([]);
  });

  it("rejects unknown files and bad positions", async () => {
    expect((await progress("nope", 10)).statusCode).toBe(404);
    const { fileId } = await seedMovie();
    expect((await progress(fileId, -5)).statusCode).toBe(400);
  });
});

describe("episodes", () => {
  it("works out what to watch next", async () => {
    const { item, episodes } = await seedShow();
    const [e1, e2, e3] = episodes;
    const nextUp = async () => (await get<LibraryItemDetail>(`/api/v1/library/${item.id}`)).nextUp;

    expect(await nextUp()).toMatchObject({ episodeId: e1!.id, episodeNumber: 1, positionSecs: 0 }); // nothing watched yet
    await progress(e1!.fileId!, 600);
    expect(await nextUp()).toMatchObject({ episodeId: e1!.id, positionSecs: 600 }); // part-way through
    await progress(e1!.fileId!, 2950);
    expect(await nextUp()).toMatchObject({ episodeId: e2!.id, positionSecs: 0 }); // finished: the next one

    const cw = await get<ContinueWatchingEntry[]>("/api/v1/watch/continue-watching");
    expect(cw).toEqual([expect.objectContaining({ kind: "next", fileId: e2!.fileId, episode: expect.objectContaining({ seasonNumber: 1, episodeNumber: 2 }) })]);

    const info = await get<PlaybackInfo>(`/api/v1/library/files/${e1!.fileId}/playback`);
    expect(info.next).toEqual({
      seasonNumber: 1,
      episodeNumber: 2,
      title: "Episode 2",
      options: [{ fileId: e2!.fileId, stream: null, quality: null, sizeBytes: 1000, seeders: 40 }],
    });
    expect((await get<PlaybackInfo>(`/api/v1/library/files/${e3!.fileId}/playback`)).next).toBeNull(); // E4 isn't downloaded

    const detail = await get<LibraryItemDetail>(`/api/v1/library/${item.id}`);
    expect(detail.seasons[0]!.episodes[0]!.progress).toMatchObject({ watched: true });
    expect(detail.watch).toMatchObject({ status: "in-progress", unwatchedEpisodes: 2 });
    expect(detail.watch.progress).toBeCloseTo(1 / 3);

    // Watching the last downloaded one leaves nothing to continue.
    await put(`/api/v1/watch/episodes/${e2!.id}/watched`, { watched: true });
    await put(`/api/v1/watch/episodes/${e3!.id}/watched`, { watched: true });
    expect(await nextUp()).toBeNull();
    expect((await get<LibraryItemDetail>(`/api/v1/library/${item.id}`)).watch).toMatchObject({ status: "watched", progress: 1, unwatchedEpisodes: 0 });
    expect(await get<ContinueWatchingEntry[]>("/api/v1/watch/continue-watching")).toEqual([]);
  });

  it("marks whole seasons and shows, but not episodes that haven't aired", async () => {
    const { item, episodes } = await seedShow();
    expect((await put(`/api/v1/watch/items/${item.id}/seasons/1/watched`, { watched: true })).statusCode).toBe(204);
    const detail = await get<LibraryItemDetail>(`/api/v1/library/${item.id}`);
    expect(detail.seasons[0]!.episodes.map((e) => e.progress?.watched ?? false)).toEqual([true, true, true, true, false]);

    await put(`/api/v1/watch/items/${item.id}/watched`, { watched: false });
    expect(await ctx.prisma.watchProgress.count()).toBe(0);
    await put(`/api/v1/watch/items/${item.id}/watched`, { watched: true });
    expect(await ctx.prisma.watchProgress.count({ where: { watched: true } })).toBe(4);
    expect((await put(`/api/v1/watch/items/${item.id}/seasons/9/watched`, { watched: true })).statusCode).toBe(404);
    expect(episodes).toHaveLength(5);
  });
});

describe("library filters and favorites", () => {
  it("filters by watch status and favorites", async () => {
    const a = await seedMovie("Alpha");
    const b = await seedMovie("Bravo");
    await seedMovie("Charlie");
    await progress(a.fileId, 300);
    await put(`/api/v1/watch/items/${b.item.id}/watched`, { watched: true });
    await put(`/api/v1/watch/favorites/${a.item.id}`);

    const titles = async (q: string) => (await get<LibraryItemSummary[]>(`/api/v1/library?sort=title&${q}`)).map((i) => i.title);
    expect(await titles("status=in-progress")).toEqual(["Alpha"]);
    expect(await titles("status=watched")).toEqual(["Bravo"]);
    expect(await titles("status=unwatched")).toEqual(["Charlie"]);
    expect(await titles("favorites=true")).toEqual(["Alpha"]);

    expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/watch/favorites/${a.item.id}`, cookies: admin })).statusCode).toBe(204);
    expect(await titles("favorites=true")).toEqual([]);
    expect((await put("/api/v1/watch/favorites/missing")).statusCode).toBe(404);
  });
});

describe("realtime", () => {
  let baseUrl: string;
  beforeAll(async () => {
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`;
  });

  const open = async (cookie: { hl_session: string }) => {
    const socket = connect(baseUrl, { path: "/socket.io", transports: ["websocket"], extraHeaders: { cookie: `hl_session=${cookie.hl_session}` } });
    await new Promise<void>((resolve, reject) => {
      socket.on("connect", resolve);
      socket.on("connect_error", reject);
    });
    return socket;
  };

  it("tells only your own devices about your progress", async () => {
    const member = await ctx.signIn("MEMBER");
    const mine = await open(admin);
    const theirs = await open(member);
    try {
      const { item, fileId } = await seedMovie();
      let leaked = false;
      theirs.on("watch:updated", () => (leaked = true));
      const received = new Promise<ServerEvent>((resolve) => mine.on("watch:updated", resolve));
      await progress(fileId, 100);
      expect(await received).toMatchObject({ type: "watch:updated", libraryItemId: item.id, episodeId: null });
      await new Promise((r) => setTimeout(r, 200));
      expect(leaked).toBe(false);
    } finally {
      mine.close();
      theirs.close();
    }
  });
});
