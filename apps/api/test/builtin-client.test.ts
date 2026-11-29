import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebTorrent from "webtorrent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prismaTorrentStore } from "@hivelive/db";
import { capsToQuery, type BrowserCaps, type DownloadView, type PreviewView } from "@hivelive/shared";
import { SecretBox } from "@hivelive/shared/node";
import { BuiltinClient } from "@hivelive/torrent-clients";
import { EngineProcess } from "@hivelive/torrent-clients/engine";
import { createTestContext, type TestContext } from "./helpers.js";

const root = mkdtempSync(join(tmpdir(), "hl-builtin-api-"));
const downloadsRoot = join(root, "downloads");
const chrome: BrowserCaps = { mse: ["h264", "aac"], mp4: ["h264", "aac"], webm: ["vp9", "opus"], nativeHls: false };
const movie = randomBytes(1_500_000);

let ctx: TestContext;
let engine: EngineProcess;
let builtin: BuiltinClient;
let seeder: WebTorrent;
let magnet: string;
let infoHash: string;
let admin: { hl_session: string };

beforeAll(async () => {
  const release = join(root, "seed", "Clip 2021");
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, "Clip.2021.1080p.mkv"), movie);
  seeder = new WebTorrent({ dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false });
  seeder.on("error", () => {});
  await new Promise((r) => seeder.once("listening", r));
  infoHash = await new Promise<string>((resolve) =>
    (seeder as unknown as { seed: (p: string, o: object, cb: (t: { infoHash: string }) => void) => void }).seed(release, { announce: [] }, (t) =>
      resolve(t.infoHash),
    ),
  );
  magnet = `magnet:?xt=urn:btih:${infoHash}&dn=Clip+2021&x.pe=127.0.0.1:${seeder.torrentPort}`;
  ctx = await createTestContext({
    env: { CACHE_ROOT: join(root, "cache"), DOWNLOADS_ROOT: downloadsRoot, PREVIEW_DISCOVERY: "magnet-peers" },
    torrents: (prisma) => {
      engine = new EngineProcess({
        previewRoot: join(root, "cache", "preview"),
        discovery: "magnet-peers",
        metadataTimeoutMs: 15_000,
        store: prismaTorrentStore(prisma, new SecretBox(Buffer.alloc(32, 7))),
      });
      builtin = new BuiltinClient(engine);
      return { engine, builtin };
    },
  });
});

afterAll(async () => {
  await ctx.close();
  await engine.close();
  await new Promise<void>((r) => seeder.destroy(() => r()));
  rmSync(root, { recursive: true, force: true });
});

beforeEach(async () => {
  // Start each test with an empty built-in client.
  for (const t of await builtin.list({})) await builtin.remove([t.hash], true);
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});
afterEach(async () => {
  await ctx.app.inject({ method: "PUT", url: "/api/v1/settings/preview", cookies: admin, payload: { enabled: false } });
});

async function storedResult(id = "res-1") {
  const result = {
    id,
    title: "Clip 2021 1080p",
    sizeBytes: movie.length,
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
  await ctx.kv.set(`hl:result:${id}`, JSON.stringify(result), 600);
  return id;
}

const until = async (check: () => Promise<boolean> | boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};

describe("built-in download client", () => {
  it("is used when no download client is saved", async () => {
    const settings = await ctx.app.inject({ method: "GET", url: "/api/v1/settings/download-client", cookies: admin });
    expect(settings.json()).toEqual({ client: null, builtin: { available: true, defaultSavePath: downloadsRoot } });
    const status = await ctx.app.inject({ method: "GET", url: "/api/v1/downloads/client-status", cookies: admin });
    expect(status.json()).toEqual({ configured: true, paused: null });
  });

  it("downloads a search result itself, into the downloads folder, and remembers it encrypted", async () => {
    const res = await ctx.app.inject({ method: "POST", url: "/api/v1/downloads", cookies: admin, payload: { resultId: await storedResult() } });
    expect(res.statusCode).toBe(201);
    expect((res.json() as DownloadView).infoHash).toBe(infoHash);

    await until(async () => (await builtin.list({ hashes: [infoHash] }))[0]?.status === "SEEDING");
    const [torrent] = await builtin.list({ hashes: [infoHash] });
    expect(torrent!.tags).toEqual(["hivelive", `hivelive-${(res.json() as DownloadView).id}`]);
    expect(torrent!.contentPath).toBe(join(downloadsRoot, infoHash, "Clip 2021"));
    expect(readFileSync(join(torrent!.contentPath!, "Clip.2021.1080p.mkv")).equals(movie)).toBe(true);

    const row = await ctx.prisma.builtinTorrent.findUniqueOrThrow({ where: { infoHash } });
    expect(row.sourceEnc).toMatch(/^v1\./);
    expect(row.sourceEnc).not.toContain("magnet");

    // Removing the download removes it from the built-in client, files and all.
    const del = await ctx.app.inject({ method: "DELETE", url: `/api/v1/downloads/${(res.json() as DownloadView).id}?deleteFiles=true`, cookies: admin });
    expect(del.statusCode).toBe(204);
    expect(await builtin.list({})).toEqual([]);
    expect(existsSync(join(downloadsRoot, infoHash))).toBe(false);
    expect(await ctx.prisma.builtinTorrent.count()).toBe(0);
  });

  it("saves its folder and speed limits, and checks the folder", async () => {
    const put = (payload: object) => ctx.app.inject({ method: "PUT", url: "/api/v1/settings/download-client", cookies: admin, payload });
    const relative = await put({ type: "builtin", savePath: "downloads" });
    expect(relative.statusCode).toBe(400);
    expect(relative.json().error.fields).toEqual({ savePath: "Enter a full folder path" });

    const folder = join(root, "elsewhere");
    const saved = await put({ type: "builtin", savePath: folder, downloadLimitKib: "500", uploadLimitKib: "" });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().client).toMatchObject({ type: "builtin", baseUrl: "", savePath: folder, downloadLimitKib: 500, uploadLimitKib: null });

    const test = await ctx.app.inject({ method: "POST", url: "/api/v1/settings/download-client/test", cookies: admin, payload: { type: "builtin", savePath: folder } });
    expect(test.json()).toEqual({ ok: true, version: "built in" });
    expect(existsSync(folder)).toBe(true);

    // External clients still need an address.
    const noUrl = await put({ type: "qbittorrent" });
    expect(noUrl.json().error.fields).toEqual({ baseUrl: "Enter the client's address" });
  });

  it("keeps the streamed torrent on Add to library instead of downloading it again", async () => {
    await ctx.app.inject({ method: "PUT", url: "/api/v1/settings/preview", cookies: admin, payload: { enabled: true } });
    const started = await ctx.app.inject({ method: "POST", url: "/api/v1/stream/preview", cookies: admin, payload: { resultId: await storedResult() } });
    const { id } = started.json() as PreviewView;
    await until(async () => {
      const view: PreviewView = (await ctx.app.inject({ method: "GET", url: `/api/v1/stream/preview/${id}?${capsToQuery(chrome)}`, cookies: admin })).json();
      return view.state === "ready" || view.state === "failed";
    });

    const kept = await ctx.app.inject({ method: "POST", url: `/api/v1/stream/preview/${id}/keep`, cookies: admin });
    expect(kept.statusCode).toBe(200);
    expect((kept.json() as PreviewView).downloadId).toBeTruthy();
    await until(async () => (await builtin.list({ hashes: [infoHash] }))[0]?.status === "SEEDING");
    // Same torrent: it stays where streaming put it.
    expect((await builtin.list({ hashes: [infoHash] }))[0]!.contentPath).toBe(join(root, "cache", "preview", infoHash, "Clip 2021"));

    // Stopping the stream leaves the download alone.
    await ctx.app.inject({ method: "DELETE", url: `/api/v1/stream/preview/${id}`, cookies: admin });
    expect((await engine.status()).streams).toBe(0);
    expect((await builtin.list({ hashes: [infoHash] }))[0]?.status).toBe("SEEDING");
  });
});
