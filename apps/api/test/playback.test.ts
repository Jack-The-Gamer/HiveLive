import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ffmpegPaths, ffmpegStatus } from "@hivelive/media";
import { capsToQuery, type BrowserCaps, type PlaybackInfo, type StreamSessionView } from "@hivelive/shared";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { copySeekTarget } from "../src/services/transcode-manager.js";
import { createTestContext, type TestContext } from "./helpers.js";

loadWorkspaceEnv(); // before checking FFmpeg, so FFMPEG_PATH from .env counts
const status = await ffmpegStatus();
const media = mkdtempSync(join(tmpdir(), "hl-playback-media-"));
const cache = mkdtempSync(join(tmpdir(), "hl-playback-cache-"));
const chrome: BrowserCaps = { mse: ["h264", "aac"], mp4: ["h264", "aac"], webm: ["vp9", "opus"], nativeHls: false };

let ctx: TestContext;
let admin: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext({ mediaRoot: media, env: { CACHE_ROOT: cache, MAX_TRANSCODES: "2" } });
});
afterAll(async () => {
  await ctx.close();
  // Windows can keep a file locked for a moment after FFmpeg exits: retry instead of failing.
  rmSync(media, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  rmSync(cache, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});

const get = (url: string, cookies = admin) => ctx.app.inject({ method: "GET", url, cookies });

/** A file in the library; with FFmpeg available, a real 8 s MKV (H.264 + AC-3, keyframe every 2 s). */
async function seed(container: "mkv" | "mp4") {
  const path = join(media, "Movies", "Test (2020)", `Test (2020).${container}`);
  mkdirSync(dirname(path), { recursive: true });
  if (status.available) {
    execFileSync(ffmpegPaths().ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=8",
      "-f", "lavfi", "-i", "sine=duration=8",
      "-c:v", "libx264", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
      "-c:a", container === "mkv" ? "ac3" : "aac",
      path,
    ]);
  } else {
    execFileSync(process.execPath, ["-e", `require("fs").writeFileSync(${JSON.stringify(path)}, Buffer.alloc(1000))`]);
  }
  const item = await ctx.prisma.libraryItem.create({
    data: { type: "MOVIE", title: "Test", year: 2020, files: { create: { path, sizeBytes: 1n, container } } },
    include: { files: true },
  });
  return item.files[0]!;
}

describe("playback info", () => {
  it("reports whether conversion is available", async () => {
    const file = await seed("mp4");
    const info: PlaybackInfo = (await get(`/api/v1/library/files/${file.id}/playback`)).json();
    expect(info.support.conversionAvailable).toBe(status.available);
    if (!status.available) expect(info.support.conversionUnavailableReason).toMatch(/FFmpeg/);
    expect(info.decision).toBeNull(); // no capabilities sent
  });

  it.skipIf(status.available)("without FFmpeg, falls back to direct play", async () => {
    const file = await seed("mkv");
    const info: PlaybackInfo = (await get(`/api/v1/library/files/${file.id}/playback?${capsToQuery(chrome)}`)).json();
    expect(info.media).toBeNull();
    expect(info.decision).toMatchObject({ mode: "direct" });
    const res = await ctx.app.inject({ method: "POST", url: `/api/v1/stream/${file.id}/sessions`, cookies: admin, payload: capsToCaps() });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("CONVERSION_UNAVAILABLE");
  });
});

function capsToCaps() {
  return Object.fromEntries(new URLSearchParams(capsToQuery(chrome)));
}

describe.skipIf(!status.available)("conversion sessions (FFmpeg)", () => {
  it("probes on demand and decides per browser", async () => {
    const file = await seed("mkv");
    const info: PlaybackInfo = (await get(`/api/v1/library/files/${file.id}/playback?${capsToQuery(chrome)}`)).json();
    expect(info.media).toMatchObject({ video: { codec: "h264", width: 320 }, audioTracks: [{ codec: "ac3" }] });
    expect(info.media!.durationSecs).toBeGreaterThan(7.5);
    expect(info.decision).toMatchObject({ mode: "remux", video: "copy", audio: "aac" });

    const row = await ctx.prisma.mediaFile.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.probedAt).not.toBeNull(); // saved for next time
  });

  it("seeks copied streams a little past the keyframe they start at", () => {
    expect(copySeekTarget(41, 40.023, true)).toBe(41);
    expect(copySeekTarget(40.023, 40.023, true)).toBeCloseTo(40.223);
    expect(copySeekTarget(0, 0, true)).toBe(0);
    expect(copySeekTarget(40.023, 40.023, false)).toBe(40.023); // transcodes start exactly where asked
  });

  it("streams HLS from the nearest keyframe, only to its owner, and stops on request", async () => {
    const file = await seed("mkv");
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/stream/${file.id}/sessions`,
      cookies: admin,
      payload: { ...capsToCaps(), startSecs: 3 },
    });
    expect(res.statusCode).toBe(201);
    const session: StreamSessionView = res.json();
    expect(session).toMatchObject({ mode: "remux" });
    expect(session.startSecs).toBeCloseTo(2, 1); // copied video starts at the 2 s keyframe

    const playlist = await get(session.playlistUrl);
    expect(playlist.statusCode).toBe(200);
    expect(playlist.headers["content-type"]).toBe("application/vnd.apple.mpegurl");
    expect(playlist.body).toContain("#EXT-X-MAP:URI=\"init.mp4\"");

    const base = session.playlistUrl.replace(/index\.m3u8$/, "");
    expect((await get(`${base}init.mp4`)).statusCode).toBe(200);
    expect((await get(`${base}seg_00000.m4s`)).headers["content-type"]).toBe("video/mp4");
    expect((await get(`${base}../../../../etc/passwd`)).statusCode).toBe(404);

    const member = await ctx.signIn("MEMBER");
    expect((await get(session.playlistUrl, member)).statusCode).toBe(404);

    const del = await ctx.app.inject({ method: "DELETE", url: `/api/v1/stream/sessions/${session.id}`, cookies: admin });
    expect(del.statusCode).toBe(204);
    expect((await get(session.playlistUrl)).statusCode).toBe(404);
  });

  it("transcodes when the browser can't decode the video, starting exactly where asked", async () => {
    const file = await seed("mkv");
    const noH264: BrowserCaps = { mse: ["vp9", "aac"], mp4: [], webm: ["vp9"], nativeHls: false };
    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/stream/${file.id}/sessions`,
      cookies: admin,
      payload: { ...Object.fromEntries(new URLSearchParams(capsToQuery(noH264))), startSecs: 3 },
    });
    const session: StreamSessionView = res.json();
    expect(session).toMatchObject({ mode: "transcode", startSecs: 3 });
    expect((await get(session.playlistUrl)).statusCode).toBe(200);
  });

  it("replaces a user's previous stream of the same file", async () => {
    const file = await seed("mkv");
    const start = (startSecs: number) =>
      ctx.app.inject({ method: "POST", url: `/api/v1/stream/${file.id}/sessions`, cookies: admin, payload: { ...capsToCaps(), startSecs } });
    const first: StreamSessionView = (await start(0)).json();
    const second: StreamSessionView = (await start(4)).json();
    expect(second.id).not.toBe(first.id);
    expect((await get(first.playlistUrl)).statusCode).toBe(404);
    expect((await get(second.playlistUrl)).statusCode).toBe(200);
  });
});
