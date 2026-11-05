import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "@hivelive/db";
import { testDatabaseUrl } from "@hivelive/runtime/testing";
import { ffmpegPaths, ffmpegStatus } from "@hivelive/media";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import type { MediaProbe } from "@hivelive/shared";
import { createProber } from "../src/processors/probe-media.js";

loadWorkspaceEnv();
const status = await ffmpegStatus();
const prisma = createPrismaClient(testDatabaseUrl());
const dir = mkdtempSync(join(tmpdir(), "hl-probe-"));
const cacheRoot = join(dir, "cache");

afterAll(async () => {
  rmSync(dir, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe.skipIf(!status.available)("probe-media (FFmpeg)", () => {
  const video = join(dir, "movie.mkv");

  beforeAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "LibraryItem", "MediaFile" CASCADE');
    const srt = join(dir, "in.srt");
    writeFileSync(srt, "1\n00:00:01,000 --> 00:00:02,000\nInside the file\n");
    execFileSync(ffmpegPaths().ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=3",
      "-f", "lavfi", "-i", "sine=duration=3",
      "-i", srt,
      "-map", "0:v", "-map", "1:a", "-map", "2:s",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", "srt",
      "-metadata:s:a:0", "language=eng", "-metadata:s:s:0", "language=fre", "-metadata:s:s:0", "title=French SDH",
      video,
    ]);
  });

  it("records streams and extracts embedded text subtitles to the cache", async () => {
    const item = await prisma.libraryItem.create({
      data: { type: "MOVIE", title: "Probe", files: { create: { path: video, sizeBytes: 1n, container: "mkv" } } },
      include: { files: true },
    });
    const file = item.files[0]!;
    const prober = createProber({ prisma, cacheRoot, log: { info() {}, warn() {} } });
    await prober.probe(file.id);

    const row = await prisma.mediaFile.findUniqueOrThrow({ where: { id: file.id }, include: { subtitles: true } });
    expect(row).toMatchObject({ videoCodec: "h264", audioCodec: "aac", width: 320, height: 180 });
    expect((row.probe as unknown as MediaProbe).audio[0]?.language).toBe("en");

    expect(row.subtitles).toHaveLength(1);
    const track = row.subtitles[0]!;
    expect(track).toMatchObject({ language: "fr", source: "embedded", format: "vtt", hearingImpaired: true });
    expect(track.path.startsWith(join(cacheRoot, "subtitles", file.id))).toBe(true);
    expect(readFileSync(track.path, "utf8")).toContain("Inside the file");

    // Running again doesn't extract twice.
    await prober.probe(file.id);
    expect(await prisma.subtitleTrack.count({ where: { mediaFileId: file.id } })).toBe(1);
    expect(existsSync(track.path)).toBe(true);
  });
});
