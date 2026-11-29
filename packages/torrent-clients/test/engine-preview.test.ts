import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebTorrent from "webtorrent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TorrentEngine, TorrentEngineError } from "../src/engine/index.js";

const root = mkdtempSync(join(tmpdir(), "hl-preview-"));
const movie = randomBytes(3 * 1024 * 1024 + 123);
let seeder: WebTorrent;
let magnet: string;
let engine: TorrentEngine;

beforeAll(async () => {
  // A torrent folder like a real release: the feature, a sample and a text file.
  const release = join(root, "seed", "Some Movie 2020");
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, "Some.Movie.2020.mkv"), movie);
  writeFileSync(join(release, "sample.mkv"), randomBytes(200_000));
  writeFileSync(join(release, "info.txt"), "hello");

  seeder = new WebTorrent({ dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false });
  seeder.on("error", () => {}); // e.g. no uTP on this port: it carries on over TCP
  await new Promise((r) => seeder.once("listening", r));
  const infoHash = await new Promise<string>((resolve) =>
    (seeder as unknown as { seed: (p: string, o: object, cb: (t: { infoHash: string }) => void) => void }).seed(
      release,
      { announce: [] },
      (t) => resolve(t.infoHash),
    ),
  );
  magnet = `magnet:?xt=urn:btih:${infoHash}&dn=Some+Movie+2020&x.pe=127.0.0.1:${seeder.torrentPort}`;
  engine = new TorrentEngine({ previewRoot: join(root, "preview"), discovery: "magnet-peers", metadataTimeoutMs: 15_000 });
});

afterAll(async () => {
  await engine.close();
  await new Promise<void>((r) => seeder.destroy(() => r()));
  rmSync(root, { recursive: true, force: true });
});

describe("TorrentEngine streaming", () => {
  it("opens a magnet and lists its videos, largest first", async () => {
    const hash = await engine.open(magnet);
    expect(await engine.name(hash)).toBe("Some Movie 2020");
    const files = await engine.videoFiles(hash);
    expect(files.map((f) => f.name)).toEqual(["Some Movie 2020/Some.Movie.2020.mkv", "Some Movie 2020/sample.mkv"]);
    expect(files[0]!.sizeBytes).toBe(movie.length);
    await engine.release(hash);
  });

  it("streams byte ranges, fetching only what's read", async () => {
    const hash = await engine.open(magnet);
    const file = (await engine.videoFiles(hash))[0]!.index;

    const start = 2 * 1024 * 1024;
    const r = await engine.respond(hash, file, `bytes=${start}-${start + 99_999}`);
    expect(r.status).toBe(206);
    expect(r.headers).toMatchObject({ "Content-Length": 100_000, "Content-Range": `bytes ${start}-${start + 99_999}/${movie.length}`, "Content-Type": "video/x-matroska" });
    const chunks: Buffer[] = [];
    for await (const c of r.body!) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).equals(movie.subarray(start, start + 100_000))).toBe(true);

    const stats = await engine.stats(hash, file);
    expect(stats.sizeBytes).toBe(movie.length);
    expect(stats.progress).toBeGreaterThan(0);
    expect(stats.progress).toBeLessThan(0.5); // nothing selected: only the range was fetched
    expect(stats.ranges).toHaveLength(1);
    expect(stats.ranges[0]![0]).toBeGreaterThan(0.5);
    expect(stats.peers).toBe(1);

    expect((await engine.respond(hash, file, `bytes=${movie.length}-`)).status).toBe(416);
    await engine.release(hash);
  });

  it("downloads the selected file in the background", async () => {
    const hash = await engine.open(magnet);
    const file = (await engine.videoFiles(hash))[0]!.index;
    await engine.select(hash, file);
    const deadline = Date.now() + 15_000;
    while (!(await engine.stats(hash, file)).done && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const stats = await engine.stats(hash, file);
    expect(stats.done).toBe(true);
    expect(stats.ranges).toEqual([[0, 1]]);
    await engine.release(hash);
  });

  it("serves FFmpeg over a local, token-protected URL", async () => {
    const hash = await engine.open(magnet);
    const file = (await engine.videoFiles(hash))[0]!.index;
    const url = await engine.localUrl(hash, file);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/[0-9a-f]{40}\/\d+$/);

    const res = await fetch(url, { headers: { Range: "bytes=10-19" } });
    expect(res.status).toBe(206);
    expect(Buffer.from(await res.arrayBuffer()).equals(movie.subarray(10, 20))).toBe(true);

    const head = await fetch(url, { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe(String(movie.length));
    expect((await fetch(url.replace(/\/[\w-]+\/([0-9a-f]{40})/, "/wrong-token/$1"))).status).toBe(404);
    await engine.release(hash);
  });

  it("shares a torrent between viewers and deletes it after the last one leaves", async () => {
    const a = await engine.open(magnet);
    const b = await engine.open(magnet);
    expect(a).toBe(b);
    expect(engine.openCount()).toBe(1);
    const file = (await engine.videoFiles(a))[0]!.index;
    for await (const _ of engine.read(a, file, { start: 0, end: 50_000 })) void _;
    expect(existsSync(join(root, "preview", a))).toBe(true);

    await engine.release(a);
    expect(engine.openCount()).toBe(1);
    await engine.release(b);
    expect(engine.openCount()).toBe(0);
    expect(existsSync(join(root, "preview", a)) && readdirSync(join(root, "preview", a)).length > 0).toBe(false);
  });

  it("gives up when nobody has the torrent, and rejects junk", async () => {
    const lonely = new TorrentEngine({ previewRoot: join(root, "lonely"), discovery: "magnet-peers", metadataTimeoutMs: 300 });
    try {
      await expect(lonely.open(`magnet:?xt=urn:btih:${"ab".repeat(20)}`)).rejects.toMatchObject({ code: "NO_METADATA" });
      expect(lonely.openCount()).toBe(0);
      await expect(lonely.open("not a torrent")).rejects.toBeInstanceOf(TorrentEngineError);
    } finally {
      await lonely.close();
    }
  });
});
