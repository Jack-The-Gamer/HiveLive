import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ffmpegPaths, ffmpegStatus } from "@hivelive/media";
import { capsToQuery, type BrowserCaps, type StreamSessionView } from "@hivelive/shared";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { createTestContext, type TestContext } from "./helpers.js";

/**
 * Several conversions at once (blueprint §14, Phase 6): the MAX_TRANSCODES limit holds when requests arrive
 * together, the API stays responsive while FFmpeg runs, and nothing is left behind afterwards.
 */
loadWorkspaceEnv();
const status = await ffmpegStatus();
const media = mkdtempSync(join(tmpdir(), "hl-load-media-"));
const cache = mkdtempSync(join(tmpdir(), "hl-load-cache-"));
const MAX = 3;
/** A browser without H.264, so every session is a real transcode (the expensive case). */
const noH264: BrowserCaps = { mse: ["vp9", "aac"], mp4: [], webm: ["vp9"], nativeHls: false };
const caps = Object.fromEntries(new URLSearchParams(capsToQuery(noH264)));

let ctx: TestContext;
let fileId: string;
/** Every session a test started, stopped afterwards so a failing test doesn't hold slots for the next. */
let started: Array<[string, { hl_session: string }]> = [];

beforeAll(async () => {
  ctx = await createTestContext({ mediaRoot: media, env: { CACHE_ROOT: cache, MAX_TRANSCODES: String(MAX) } });
});
afterAll(async () => {
  await ctx?.close();
  // Windows can keep a file locked for a moment after FFmpeg exits: retry instead of failing.
  rmSync(media, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  rmSync(cache, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
afterEach(async () => {
  for (const [id, cookies] of started) await stop(id, cookies);
  started = [];
});
beforeEach(async () => {
  await ctx.reset();
  // 60 s of 720p: long enough that conversions are still running while the test looks at them.
  const path = join(media, "Movies", "Load (2020)", "Load (2020).mkv");
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    execFileSync(ffmpegPaths().ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24:duration=60",
      "-f", "lavfi", "-i", "sine=duration=60",
      "-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-pix_fmt", "yuv420p",
      "-c:a", "ac3",
      path,
    ]);
  }
  const item = await ctx.prisma.libraryItem.create({
    data: { type: "MOVIE", title: "Load", year: 2020, files: { create: { path, sizeBytes: 1n, container: "mkv" } } },
    include: { files: true },
  });
  fileId = item.files[0]!.id;
});

async function start(cookies: { hl_session: string }, startSecs = 0) {
  const res = await ctx.app.inject({ method: "POST", url: `/api/v1/stream/${fileId}/sessions`, cookies, payload: { ...caps, startSecs } });
  if (res.statusCode === 201) started.push([res.json().id, cookies]);
  return res;
}
const get = (url: string, cookies: { hl_session: string }) => ctx.app.inject({ method: "GET", url, cookies });
const stop = (id: string, cookies: { hl_session: string }) =>
  ctx.app.inject({ method: "DELETE", url: `/api/v1/stream/sessions/${id}`, cookies });
/** Conversion folders in the cache: one per live session. */
const sessionDirs = () => (existsSync(join(cache, "transcode")) ? readdirSync(join(cache, "transcode")) : []);

describe.skipIf(!status.available)("many conversions at once (FFmpeg)", () => {
  it("never runs more than MAX_TRANSCODES, even when requests arrive together", async () => {
    const users = await Promise.all(Array.from({ length: MAX * 2 }, (_, i) => ctx.signIn("MEMBER", `viewer${i}`)));
    const responses = await Promise.all(users.map((u) => start(u)));
    const codes = responses.map((r) => r.statusCode).sort();

    expect(codes.filter((c) => c === 201)).toHaveLength(MAX);
    expect(codes.filter((c) => c === 503)).toHaveLength(MAX);
    for (const r of responses.filter((r) => r.statusCode === 503)) expect(r.json().error.code).toBe("TOO_MANY_STREAMS");
    expect(sessionDirs().length).toBeLessThanOrEqual(MAX);

    // Every admitted viewer gets a playable stream.
    const admitted = responses.map((r, i) => [r, users[i]!] as const).filter(([r]) => r.statusCode === 201);
    for (const [r, user] of admitted) {
      const session: StreamSessionView = r.json();
      expect((await get(session.playlistUrl, user)).statusCode).toBe(200);
      expect((await get(session.playlistUrl.replace("index.m3u8", "seg_00000.m4s"), user)).statusCode).toBe(200);
    }
    for (const [r, user] of admitted) expect((await stop(r.json().id, user)).statusCode).toBe(204);
    // Stopped sessions leave nothing in the cache.
    await new Promise((r) => setTimeout(r, 300));
    expect(sessionDirs()).toEqual([]);
  });

  it("keeps one stream per viewer when they seek several times in a row", async () => {
    const viewer = await ctx.signIn("MEMBER", "seeker");
    const responses = await Promise.all([0, 10, 20, 30, 40].map((t) => start(viewer, t)));
    // Each one either started (and was then replaced) or noticed a newer one and gave up.
    for (const r of responses) {
      expect([201, 409]).toContain(r.statusCode);
      if (r.statusCode === 409) expect(r.json().error.code).toBe("STREAM_REPLACED");
    }

    // Only one survives (the requests don't reach the converter in the order they were sent).
    const sessions = responses.filter((r) => r.statusCode === 201).map((r) => r.json() as StreamSessionView);
    const live = [];
    for (const s of sessions) if ((await get(s.playlistUrl, viewer)).statusCode === 200) live.push(s);
    expect(live).toHaveLength(1);
    expect(sessionDirs()).toHaveLength(1);

    // ...and seeking didn't use up other viewers' slots.
    const others = await Promise.all(Array.from({ length: MAX - 1 }, (_, i) => ctx.signIn("MEMBER", `other${i}`)));
    for (const o of others) expect((await start(o)).statusCode).toBe(201);
  });

  it("stays responsive while the server converts as much as it can", async () => {
    const users = await Promise.all(Array.from({ length: MAX }, (_, i) => ctx.signIn("MEMBER", `busy${i}`)));
    const sessions = await Promise.all(users.map(async (u) => [(await start(u)).json() as StreamSessionView, u] as const));

    // Wait until every conversion has produced its first segment, so that isn't counted as slowness.
    for (const [s, u] of sessions) expect((await get(s.playlistUrl, u)).statusCode).toBe(200);

    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    const latencies: number[] = [];
    const until = Date.now() + 5_000;
    while (Date.now() < until) {
      const t = performance.now();
      // Each viewer fetches the playlist like hls.js does, and someone loads a page.
      await Promise.all([
        ...sessions.map(([s, u]) => get(s.playlistUrl, u)),
        ctx.app.inject({ method: "GET", url: "/api/v1/health" }),
      ]);
      latencies.push(performance.now() - t);
      await new Promise((r) => setTimeout(r, 200));
    }
    lag.disable();

    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)]!;
    const maxLagMs = lag.max / 1e6;
    process.stderr.write(`${MAX} conversions: request p95 ${p95.toFixed(0)} ms, event loop lag max ${maxLagMs.toFixed(0)} ms\n`);
    // Generous: on a 2-core CI runner, three software encodes leave little CPU for anything (Windows measured
    // p95 598 ms, lag 208 ms; a desktop 14 ms and 34 ms). Blocking the event loop, the failure this catches,
    // shows up as whole seconds.
    expect(p95).toBeLessThan(1500);
    expect(maxLagMs).toBeLessThan(750);
  }, 30_000);
});
