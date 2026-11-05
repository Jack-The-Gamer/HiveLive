import { mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { createPrismaClient, type DownloadJob } from "@hivelive/db";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { createOrganizer } from "../src/processors/organize-library.js";
import { sanitizeSegment } from "../src/library/naming.js";

loadWorkspaceEnv();
const prisma = createPrismaClient(process.env.DATABASE_URL_TEST);
const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
redisUrl.pathname = "/15";
const redis = new Redis(redisUrl.toString());

const tmp = mkdtempSync(join(tmpdir(), "hivelive-organize-"));
const downloads = join(tmp, "downloads");
const media = join(tmp, "media");
const organizer = createOrganizer({ prisma, redis, mediaRoot: media, log: { info() {}, warn() {}, error() {} } });

let userId: string;

afterAll(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await prisma.$disconnect();
  await redis.quit();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "LibraryItem", "MediaFile", "DownloadClientConfig" CASCADE');
  rmSync(downloads, { recursive: true, force: true });
  rmSync(media, { recursive: true, force: true });
  mkdirSync(downloads, { recursive: true });
  userId = (await prisma.user.create({ data: { username: "admin", passwordHash: "x", role: "ADMIN" } })).id;
});

/** Creates fake files (content doesn't matter to the organizer). */
function makeFiles(files: Record<string, number>) {
  for (const [rel, size] of Object.entries(files)) {
    const full = join(downloads, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, Buffer.alloc(size, 1));
  }
}

async function finishedJob(title: string, downloadedPath: string): Promise<DownloadJob> {
  return prisma.downloadJob.create({
    data: { userId, title, source: "sealed", status: "SEEDING", progress: 1, downloadedPath },
  });
}

async function organize(job: DownloadJob) {
  await organizer.organize(job.id);
  return prisma.downloadJob.findUniqueOrThrow({ where: { id: job.id } });
}

describe("organize-library", () => {
  it("hardlinks a movie into Movies/Title (Year)/ and records it", async () => {
    makeFiles({
      "Sintel.2010.1080p/Sintel.2010.1080p.mkv": 5000,
      "Sintel.2010.1080p/Sample/sintel-sample.mkv": 100,
      "Sintel.2010.1080p/Sintel.nfo": 10,
    });
    const job = await organize(await finishedJob("Sintel.2010.1080p.BluRay", join(downloads, "Sintel.2010.1080p")));

    expect(job.status).toBe("COMPLETE");
    expect(job.errorMessage).toBeNull();
    const dest = join(media, "Movies", "Sintel (2010)", "Sintel (2010) - 1080p.mkv");
    expect(existsSync(dest)).toBe(true);
    // Same inode = hardlink: qBittorrent keeps seeding and no extra disk is used.
    expect(statSync(dest).ino).toBe(statSync(join(downloads, "Sintel.2010.1080p/Sintel.2010.1080p.mkv")).ino);

    const item = await prisma.libraryItem.findUniqueOrThrow({ where: { id: job.libraryItemId! }, include: { files: true } });
    expect(item).toMatchObject({ type: "MOVIE", title: "Sintel", year: 2010 });
    expect(item.files).toHaveLength(1);
    expect(item.files[0]).toMatchObject({ path: dest, container: "mkv", resolution: "1080p", sizeBytes: 5000n });
  });

  it("files a season pack as episodes and reuses the show on later downloads", async () => {
    makeFiles({
      "Severance.S01.1080p/Severance.S01E01.Good.News.1080p.mkv": 3000,
      "Severance.S01.1080p/Severance.S01E02.Half.Loop.1080p.mkv": 3000,
      "Severance.S01.1080p/extras/behind.the.scenes.mkv": 2000,
    });
    const job = await organize(await finishedJob("Severance.S01.1080p.WEB-DL", join(downloads, "Severance.S01.1080p")));
    expect(job.status).toBe("COMPLETE");
    expect(job.errorMessage).toMatch(/Skipped behind\.the\.scenes\.mkv/);
    expect(existsSync(join(media, "TV", "Severance", "Season 01", "Severance - S01E01.mkv"))).toBe(true);
    expect(existsSync(join(media, "TV", "Severance", "Season 01", "Severance - S01E02.mkv"))).toBe(true);

    makeFiles({ "Severance.S01E03.1080p.mkv": 3000 });
    const next = await organize(await finishedJob("Severance.S01E03.1080p", join(downloads, "Severance.S01E03.1080p.mkv")));
    expect(next.libraryItemId).toBe(job.libraryItemId);

    const show = await prisma.libraryItem.findUniqueOrThrow({
      where: { id: job.libraryItemId! },
      include: { seasons: { include: { episodes: { include: { file: true } } } } },
    });
    expect(show.type).toBe("TV");
    expect(show.seasons[0]?.episodes.map((e) => e.episodeNumber).sort()).toEqual([1, 2, 3]);
    expect(show.seasons[0]?.episodes.every((e) => e.file)).toBe(true);
  });

  it("recognises anime-style releases", async () => {
    makeFiles({ "[SubsPlease] Frieren - 05 (1080p) [ABCD1234].mkv": 2000 });
    const job = await organize(
      await finishedJob("[SubsPlease] Frieren - 05 (1080p)", join(downloads, "[SubsPlease] Frieren - 05 (1080p) [ABCD1234].mkv")),
    );
    expect(job.status).toBe("COMPLETE");
    expect(existsSync(join(media, "Anime", "Frieren", "Season 01", "Frieren - S01E05.mkv"))).toBe(true);
  });

  it("applies the download client's path mapping", async () => {
    makeFiles({ "Nosferatu.1922.mp4": 1000 });
    await prisma.downloadClientConfig.create({
      data: { type: "qbittorrent", baseUrl: "http://x", remotePath: "/data/torrents", localPath: downloads },
    });
    const job = await organize(await finishedJob("Nosferatu 1922", "/data/torrents/Nosferatu.1922.mp4"));
    expect(job.status).toBe("COMPLETE");
    expect(existsSync(join(media, "Movies", "Nosferatu (1922)", "Nosferatu (1922).mp4"))).toBe(true);
  });

  it("explains problems instead of failing silently", async () => {
    const missing = await organize(await finishedJob("Gone 2020", join(downloads, "nope")));
    expect(missing.status).toBe("FAILED");
    expect(missing.errorMessage).toMatch(/can't see the download.*path mapping/);

    makeFiles({ "Docs/readme.txt": 10 });
    const noVideo = await organize(await finishedJob("Docs 2020", join(downloads, "Docs")));
    expect(noVideo.errorMessage).toBe("No video files found in this download");
    expect(await prisma.libraryItem.count()).toBe(0);
  });

  it("is safe to run twice", async () => {
    makeFiles({ "Sintel.2010.mkv": 5000 });
    const job = await finishedJob("Sintel 2010", join(downloads, "Sintel.2010.mkv"));
    await organize(job);
    await prisma.downloadJob.update({ where: { id: job.id }, data: { status: "SEEDING" } });
    const again = await organize(job);
    expect(again.status).toBe("COMPLETE");
    expect(await prisma.mediaFile.count()).toBe(1);
  });
});

describe("subtitles that come with the download", () => {
  it("keeps a movie's subtitles next to it, with languages from their names", async () => {
    makeFiles({
      "Sintel.2010.1080p/Sintel.2010.1080p.mkv": 5000,
      "Sintel.2010.1080p/Sintel.2010.1080p.en.srt": 10,
      "Sintel.2010.1080p/Subs/2_English.srt": 10,
      "Sintel.2010.1080p/Subs/French.sdh.srt": 10,
    });
    const job = await finishedJob("Sintel.2010.1080p", join(downloads, "Sintel.2010.1080p"));
    await organize(job);

    const dir = join(media, "Movies", "Sintel (2010)");
    expect(existsSync(join(dir, "Sintel (2010) - 1080p.en.srt"))).toBe(true);
    expect(existsSync(join(dir, "Sintel (2010) - 1080p.en.2.srt"))).toBe(true);
    expect(existsSync(join(dir, "Sintel (2010) - 1080p.fr.sdh.srt"))).toBe(true);

    const tracks = await prisma.subtitleTrack.findMany({ orderBy: { path: "asc" } });
    expect(tracks.map((t) => [t.language, t.hearingImpaired, t.source])).toEqual([
      ["en", false, "local"],
      ["en", false, "local"],
      ["fr", true, "local"],
    ]);

    // Running again doesn't duplicate anything.
    await prisma.downloadJob.update({ where: { id: job.id }, data: { status: "SEEDING" } });
    await organize(job);
    expect(await prisma.subtitleTrack.count()).toBe(3);
  });

  it("matches episode subtitles to the right episode", async () => {
    makeFiles({
      "Show.S01/Show.S01E01.mkv": 3000,
      "Show.S01/Show.S01E02.mkv": 3000,
      "Show.S01/Subs/Show.S01E01/2_English.srt": 10,
      "Show.S01/Show.S01E02.es.srt": 10,
      "Show.S01/Subs/random.srt": 10, // can't tell which episode: skipped
    });
    await organize(await finishedJob("Show.S01.1080p", join(downloads, "Show.S01")));

    const season = join(media, "TV", "Show", "Season 01");
    expect(existsSync(join(season, "Show - S01E01.en.srt"))).toBe(true);
    expect(existsSync(join(season, "Show - S01E02.es.srt"))).toBe(true);
    const tracks = await prisma.subtitleTrack.findMany({ include: { mediaFile: { include: { episode: true } } } });
    expect(tracks.map((t) => [t.mediaFile.episode?.episodeNumber, t.language]).sort()).toEqual([
      [1, "en"],
      [2, "es"],
    ]);
  });
});

describe("sanitizeSegment", () => {
  it("removes characters that are illegal in file names", () => {
    expect(sanitizeSegment('Mission: Impossible / "Fallout"?')).toBe("Mission Impossible Fallout");
    expect(sanitizeSegment("CON")).toBe("CON_");
    expect(sanitizeSegment("Trailing dots...")).toBe("Trailing dots");
  });
});
