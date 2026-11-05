import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LibraryItemDetail, LibraryItemSummary, PlaybackInfo } from "@hivelive/shared";
import { QUEUES } from "@hivelive/shared";
import { parseRange } from "../src/lib/range.js";
import { createTestContext, type TestContext } from "./helpers.js";

const media = mkdtempSync(join(tmpdir(), "hivelive-api-media-"));
const CONTENT = Buffer.from("0123456789".repeat(100)); // 1000 bytes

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
  rmSync(join(media, "Movies"), { recursive: true, force: true });
  rmSync(join(media, "TV"), { recursive: true, force: true });
  admin = await ctx.signIn("ADMIN");
});

function writeMedia(rel: string): string {
  const full = join(media, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, CONTENT);
  return full;
}

async function seedMovie() {
  const path = writeMedia("Movies/Sintel (2010)/Sintel (2010) - 1080p.mp4");
  const item = await ctx.prisma.libraryItem.create({
    data: {
      type: "MOVIE",
      title: "Sintel",
      year: 2010,
      files: { create: { path, sizeBytes: BigInt(CONTENT.length), container: "mp4", resolution: "1080p" } },
    },
    include: { files: true },
  });
  return { item, file: item.files[0]!, path };
}

async function seedShow() {
  const item = await ctx.prisma.libraryItem.create({ data: { type: "TV", title: "Severance" } });
  const season = await ctx.prisma.season.create({ data: { libraryItemId: item.id, seasonNumber: 1 } });
  for (const n of [1, 2]) {
    const path = writeMedia(`TV/Severance/Season 01/Severance - S01E0${n}.mkv`);
    const episode = await ctx.prisma.episode.create({ data: { seasonId: season.id, episodeNumber: n } });
    await ctx.prisma.mediaFile.create({
      data: { path, sizeBytes: 1000n, container: "mkv", libraryItemId: item.id, episodeId: episode.id },
    });
  }
  return item;
}

const get = (url: string, headers: Record<string, string> = {}, cookies = admin) =>
  ctx.app.inject({ method: "GET", url, cookies, headers });

describe("library", () => {
  it("lists titles with their files, and hides titles without files", async () => {
    await seedMovie();
    await seedShow();
    await ctx.prisma.libraryItem.create({ data: { type: "MOVIE", title: "Ghost" } });

    const all: LibraryItemSummary[] = (await get("/api/v1/library?sort=title")).json();
    expect(all.map((i) => i.title)).toEqual(["Severance", "Sintel"]);
    expect(all[1]).toMatchObject({ type: "MOVIE", year: 2010, fileCount: 1, totalBytes: 1000, resolutions: ["1080p"] });
    expect(all[0]).toMatchObject({ type: "TV", seasonCount: 1, episodeCount: 2, fileCount: 2 });

    const tv: LibraryItemSummary[] = (await get("/api/v1/library?type=TV")).json();
    expect(tv.map((i) => i.title)).toEqual(["Severance"]);
    const search: LibraryItemSummary[] = (await get("/api/v1/library?q=sin")).json();
    expect(search.map((i) => i.title)).toEqual(["Sintel"]);
  });

  it("shows a title's files or seasons", async () => {
    const { item } = await seedMovie();
    const movie: LibraryItemDetail = (await get(`/api/v1/library/${item.id}`)).json();
    expect(movie.files[0]).toMatchObject({ fileName: "Sintel (2010) - 1080p.mp4", playable: "yes", sizeBytes: 1000 });
    expect(movie.files[0]?.relativePath).toBe(join("Movies", "Sintel (2010)", "Sintel (2010) - 1080p.mp4"));

    const show = await seedShow();
    const detail: LibraryItemDetail = (await get(`/api/v1/library/${show.id}`)).json();
    expect(detail.files).toEqual([]);
    expect(detail.seasons[0]?.episodes.map((e) => [e.episodeNumber, e.file?.playable])).toEqual([
      [1, "maybe"],
      [2, "maybe"],
    ]);
    expect((await get("/api/v1/library/nope")).statusCode).toBe(404);
  });

  it("describes a file for the player", async () => {
    const { file } = await seedMovie();
    const info: PlaybackInfo = (await get(`/api/v1/library/files/${file.id}/playback`)).json();
    expect(info).toMatchObject({ item: { title: "Sintel", year: 2010 }, episode: null, file: { id: file.id } });
  });

  it("removes a title, deleting only organized files and empty folders", async () => {
    const { item, path } = await seedMovie();
    const member = await ctx.signIn("MEMBER");
    expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/library/${item.id}`, cookies: member })).statusCode).toBe(403);

    const res = await ctx.app.inject({ method: "DELETE", url: `/api/v1/library/${item.id}?deleteFiles=true`, cookies: admin });
    expect(res.statusCode).toBe(204);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(media, "Movies", "Sintel (2010)"))).toBe(false);
    expect(existsSync(join(media, "Movies"))).toBe(true); // type folder stays
    expect(await ctx.prisma.mediaFile.count()).toBe(0);
  });
});

describe("streaming", () => {
  it("serves the whole file, byte ranges and suffix ranges", async () => {
    const { file } = await seedMovie();
    const url = `/api/v1/stream/${file.id}`;

    const full = await get(url);
    expect(full.statusCode).toBe(200);
    expect(full.headers).toMatchObject({ "accept-ranges": "bytes", "content-type": "video/mp4", "content-length": "1000" });
    expect(full.rawPayload.equals(CONTENT)).toBe(true);

    const part = await get(url, { range: "bytes=10-19" });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 10-19/1000");
    expect(part.body).toBe("0123456789");

    const open = await get(url, { range: "bytes=995-" });
    expect(open.headers["content-range"]).toBe("bytes 995-999/1000");
    expect(open.body).toBe("56789");

    const suffix = await get(url, { range: "bytes=-3" });
    expect(suffix.body).toBe("789");

    const bad = await get(url, { range: "bytes=5000-" });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers["content-range"]).toBe("bytes */1000");
  });

  it("requires sign-in and refuses files outside the library", async () => {
    const { file } = await seedMovie();
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/stream/${file.id}` })).statusCode).toBe(401);

    const outside = join(tmpdir(), "hivelive-outside.mp4");
    writeFileSync(outside, CONTENT);
    await ctx.prisma.mediaFile.update({ where: { id: file.id }, data: { path: outside } });
    expect((await get(`/api/v1/stream/${file.id}`)).statusCode).toBe(403);
    rmSync(outside);
  });

  it("reports files that vanished from disk", async () => {
    const { file, path } = await seedMovie();
    rmSync(path);
    expect((await get(`/api/v1/stream/${file.id}`)).statusCode).toBe(410);
  });
});

describe("retry organizing", () => {
  it("queues a finished download for the worker", async () => {
    const user = await ctx.prisma.user.findFirstOrThrow();
    const job = await ctx.prisma.downloadJob.create({
      data: { userId: user.id, title: "Sintel", source: "x", status: "FAILED", progress: 1, downloadedPath: "/d/Sintel" },
    });
    const queue = new Queue(QUEUES.organizeLibrary, { connection: ctx.redis });
    try {
      const res = await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${job.id}/organize`, cookies: admin });
      expect(res.json()).toMatchObject({ status: "ORGANIZING", errorMessage: null });
      const queued = await queue.getJobs(["waiting"]);
      expect(queued.map((j) => j.data)).toContainEqual({ downloadJobId: job.id });

      await ctx.prisma.downloadJob.update({ where: { id: job.id }, data: { progress: 0.5, status: "DOWNLOADING" } });
      const early = await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${job.id}/organize`, cookies: admin });
      expect(early.statusCode).toBe(409);
    } finally {
      await queue.close();
    }
  });
});

describe("parseRange", () => {
  it.each([
    [undefined, { kind: "full" }],
    ["bytes=0-0", { kind: "partial", start: 0, end: 0 }],
    ["bytes=0-99999", { kind: "partial", start: 0, end: 999 }],
    ["bytes=-0", { kind: "unsatisfiable" }],
    ["bytes=1000-", { kind: "unsatisfiable" }],
    ["bytes=5-2", { kind: "unsatisfiable" }],
    ["bytes=0-1,5-6", { kind: "full" }],
    ["items=0-1", { kind: "full" }],
  ])("%s", (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });
});
