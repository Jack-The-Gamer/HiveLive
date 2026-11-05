import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebTorrent from "webtorrent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ffmpegPaths, ffmpegStatus } from "@hivelive/media";
import { capsToQuery, type BrowserCaps, type DownloadView, type PreviewView, type StreamSessionView } from "@hivelive/shared";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { startMockQbittorrent } from "../../../scripts/mock-qbittorrent.mjs";
import { createTestContext, type TestContext } from "./helpers.js";

loadWorkspaceEnv();
const status = await ffmpegStatus();
const root = mkdtempSync(join(tmpdir(), "hl-preview-api-"));
const chrome: BrowserCaps = { mse: ["h264", "aac"], mp4: ["h264", "aac"], webm: ["vp9", "opus"], nativeHls: false };

let ctx: TestContext;
let qbit: Awaited<ReturnType<typeof startMockQbittorrent>>;
let seeder: WebTorrent;
let magnet: string;
let infoHash: string;
let admin: { hl_session: string };

/** A release folder: the feature (MKV, AC-3 audio) and a smaller MP4 extra. Real video when FFmpeg is here. */
function makeRelease(dir: string) {
  mkdirSync(join(dir, "Extras"), { recursive: true });
  const mkv = join(dir, "Clip.2020.1080p.mkv");
  const mp4 = join(dir, "Extras", "Clip.Trailer.mp4");
  if (!status.available) {
    writeFileSync(mkv, randomBytes(2_000_000));
    writeFileSync(mp4, randomBytes(500_000));
    return;
  }
  const ff = ffmpegPaths().ffmpeg;
  const src = ["-f", "lavfi", "-i", "testsrc=size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440"];
  execFileSync(ff, ["-v", "error", "-y", ...src, "-t", "8", "-c:v", "libx264", "-g", "48", "-pix_fmt", "yuv420p", "-c:a", "ac3", mkv]);
  execFileSync(ff, ["-v", "error", "-y", ...src, "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", mp4]);
}

beforeAll(async () => {
  const release = join(root, "seed", "Clip 2020");
  makeRelease(release);
  seeder = new WebTorrent({ dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false });
  seeder.on("error", () => {}); // e.g. no uTP on this port: it carries on over TCP
  await new Promise((r) => seeder.once("listening", r));
  infoHash = await new Promise<string>((resolve) =>
    (seeder as unknown as { seed: (p: string, o: object, cb: (t: { infoHash: string }) => void) => void }).seed(release, { announce: [] }, (t) =>
      resolve(t.infoHash),
    ),
  );
  magnet = `magnet:?xt=urn:btih:${infoHash}&dn=Clip+2020&x.pe=127.0.0.1:${seeder.torrentPort}`;
  qbit = await startMockQbittorrent({ durationMs: 60_000 });
  ctx = await createTestContext({
    env: { CACHE_ROOT: join(root, "cache"), PREVIEW_DISCOVERY: "magnet-peers", MAX_PREVIEWS: "2" },
  });
});

afterAll(async () => {
  await ctx.close();
  await qbit.close();
  await new Promise<void>((r) => seeder.destroy(() => r()));
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  await ctx.reset();
  qbit.torrents.clear();
  admin = await ctx.signIn("ADMIN");
});

// Turning previews off stops every open one, so tests don't leave them running.
afterEach(async () => {
  await enable(false);
});

const enable = (on = true, cookies = admin) =>
  ctx.app.inject({ method: "PUT", url: "/api/v1/settings/preview", cookies, payload: { enabled: on } });

/** A search result as the indexer service stores it. */
async function storedResult(id = "res-1") {
  const result = {
    id,
    title: "Clip 2020 1080p",
    sizeBytes: 3_000_000,
    seeders: 1,
    leechers: 0,
    indexerName: "Mock",
    publishedAt: null,
    quality: "1080p",
    infoHash,
    magnetUri: magnet,
    indexerId: "mock",
    guid: id,
    downloadUrl: null,
  };
  await ctx.redis.set(`hl:result:${id}`, JSON.stringify(result), "EX", 600);
  return id;
}

async function start(cookies = admin): Promise<PreviewView> {
  const res = await ctx.app.inject({ method: "POST", url: "/api/v1/stream/preview", cookies, payload: { resultId: await storedResult() } });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function waitReady(id: string, cookies = admin): Promise<PreviewView> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const res = await ctx.app.inject({ method: "GET", url: `/api/v1/stream/preview/${id}?${capsToQuery(chrome)}`, cookies });
    const view: PreviewView = res.json();
    if (view.state === "ready" || view.state === "failed" || Date.now() > deadline) return view;
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe("preview streaming", () => {
  it("is off until an admin turns it on", async () => {
    const support = await ctx.app.inject({ method: "GET", url: "/api/v1/stream/preview/support", cookies: admin });
    expect(support.json()).toEqual({ enabled: false });
    const res = await ctx.app.inject({ method: "POST", url: "/api/v1/stream/preview", cookies: admin, payload: { resultId: await storedResult() } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("PREVIEW_DISABLED");

    const member = await ctx.signIn("MEMBER");
    expect((await enable(true, member)).statusCode).toBe(403);
    expect((await enable(true)).json()).toEqual({ enabled: true });
    expect((await ctx.app.inject({ method: "GET", url: "/api/v1/stream/preview/support", cookies: member })).json()).toEqual({ enabled: true });
  });

  it("connects, picks the main video and streams it with byte ranges", async () => {
    await enable();
    const started = await start();
    expect(started).toMatchObject({ state: "connecting", title: "Clip 2020 1080p", directUrl: null });

    const view = await waitReady(started.id);
    expect(view.state).toBe("ready");
    expect(view.files.map((f) => f.name)).toEqual(["Clip 2020/Clip.2020.1080p.mkv", "Clip 2020/Extras/Clip.Trailer.mp4"]);
    expect(view.fileIndex).toBe(view.files[0]!.index);
    expect(view.playback?.container).toBe("mkv");
    expect(view.stats).toMatchObject({ peers: 1 });

    const file = readFileSync(join(root, "seed", "Clip 2020", "Clip.2020.1080p.mkv"));
    const res = await ctx.app.inject({ method: "GET", url: view.directUrl!, cookies: admin, headers: { range: "bytes=100-199" } });
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(`bytes 100-199/${file.length}`);
    expect(res.headers["content-type"]).toBe("video/x-matroska");
    expect(res.rawPayload.equals(file.subarray(100, 200))).toBe(true);

    // Someone else's preview is invisible.
    const member = await ctx.signIn("MEMBER");
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/stream/preview/${view.id}`, cookies: member })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: "GET", url: view.directUrl!, cookies: member })).statusCode).toBe(404);
  });

  it("switches to another video in the torrent", async () => {
    await enable();
    const { id } = await start();
    const ready = await waitReady(id);
    const trailer = ready.files.find((f) => f.name.endsWith(".mp4"))!;
    const res = await ctx.app.inject({ method: "PUT", url: `/api/v1/stream/preview/${id}/file`, cookies: admin, payload: { fileIndex: trailer.index } });
    expect(res.statusCode).toBe(200);
    const view = await waitReady(id);
    expect(view).toMatchObject({ state: "ready", fileIndex: trailer.index });
    expect(view.playback?.container).toBe("mp4");
    if (status.available) expect(view.playback?.decision?.mode).toBe("direct");
  });

  it.skipIf(!status.available)("converts what the browser can't play, reading from the swarm", async () => {
    await enable();
    const { id } = await start();
    const view = await waitReady(id);
    expect(view.playback?.decision).toMatchObject({ mode: "remux", video: "copy", audio: "aac" }); // MKV + AC-3
    expect(view.playback?.media?.durationSecs).toBeCloseTo(8, 0);

    const res = await ctx.app.inject({
      method: "POST",
      url: `/api/v1/stream/preview/${id}/sessions`,
      cookies: admin,
      payload: { ...Object.fromEntries(new URLSearchParams(capsToQuery(chrome))), startSecs: 0 },
    });
    expect(res.statusCode).toBe(201);
    const session: StreamSessionView = res.json();
    const playlist = await ctx.app.inject({ method: "GET", url: session.playlistUrl, cookies: admin });
    expect(playlist.statusCode).toBe(200);
    expect(playlist.body).toContain("#EXT-X-MAP");
    const seg = await ctx.app.inject({ method: "GET", url: session.playlistUrl.replace("index.m3u8", "seg_00000.m4s"), cookies: admin });
    expect(seg.statusCode).toBe(200);
  }, 60_000);

  it("hands the torrent to the download client with Add to library", async () => {
    await enable();
    await ctx.app.inject({
      method: "PUT",
      url: "/api/v1/settings/download-client",
      cookies: admin,
      payload: { baseUrl: qbit.url, username: "admin", password: "adminadmin", savePath: "/media/downloads" },
    });
    const { id } = await start();
    const res = await ctx.app.inject({ method: "POST", url: `/api/v1/stream/preview/${id}/keep`, cookies: admin });
    expect(res.statusCode).toBe(200);
    const view: PreviewView = res.json();
    expect(view.downloadId).toBeTruthy();

    const downloads: DownloadView[] = (await ctx.app.inject({ method: "GET", url: "/api/v1/downloads", cookies: admin })).json();
    expect(downloads).toEqual([expect.objectContaining({ id: view.downloadId, infoHash, title: "Clip 2020 1080p" })]);
    expect(qbit.torrents.size).toBe(1);
    // Asking again doesn't add it twice.
    expect((await ctx.app.inject({ method: "POST", url: `/api/v1/stream/preview/${id}/keep`, cookies: admin })).json().downloadId).toBe(view.downloadId);
  });

  it("stops on request, when replaced, and when turned off", async () => {
    await enable();
    const first = await start();
    await waitReady(first.id);
    const second = await start(); // one preview per user
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/stream/preview/${first.id}`, cookies: admin })).statusCode).toBe(404);

    expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/stream/preview/${second.id}`, cookies: admin })).statusCode).toBe(204);
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/stream/preview/${second.id}`, cookies: admin })).statusCode).toBe(404);

    const third = await start();
    await enable(false);
    expect((await ctx.app.inject({ method: "GET", url: `/api/v1/stream/preview/${third.id}`, cookies: admin })).statusCode).toBe(404);
  });

  it("reports a torrent nobody is sharing", async () => {
    await enable();
    const id = "res-lonely";
    await ctx.redis.set(
      `hl:result:${id}`,
      JSON.stringify({ id, title: "Nothing", sizeBytes: 1, seeders: 0, leechers: 0, indexerName: "Mock", publishedAt: null, quality: null, infoHash: null, magnetUri: "not-a-magnet", indexerId: "m", guid: id, downloadUrl: null }),
    );
    const res = await ctx.app.inject({ method: "POST", url: "/api/v1/stream/preview", cookies: admin, payload: { resultId: id } });
    const view = await waitReady(res.json().id);
    expect(view.state).toBe("failed");
    expect(view.error).toMatch(/valid magnet/i);
  });
});
