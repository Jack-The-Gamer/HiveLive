import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebTorrent from "webtorrent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BuiltinClient } from "../src/builtin.js";
import { TorrentEngine, type SavedTorrent, type TorrentStore } from "../src/engine/index.js";

const root = mkdtempSync(join(tmpdir(), "hl-builtin-"));
const downloads = join(root, "downloads");

interface Seeded {
  infoHash: string;
  magnet: string;
  torrentFile: Uint8Array;
  movie: Buffer;
  name: string;
}

let seeder: WebTorrent;
let server: Server;
let serverUrl: string;
const releases: Seeded[] = [];

/** The store HiveLive keeps in the database, in memory (copies, like a round trip through the database). */
class MemoryStore implements TorrentStore {
  readonly rows = new Map<string, SavedTorrent>();
  async all() {
    return [...this.rows.values()].map((r) => ({ ...r, tags: [...r.tags] }));
  }
  async save(t: SavedTorrent) {
    this.rows.set(t.infoHash, { ...t, tags: [...t.tags] });
  }
  async remove(infoHash: string) {
    this.rows.delete(infoHash);
  }
}

async function seed(name: string): Promise<Seeded> {
  const dir = join(root, "seed", name);
  mkdirSync(dir, { recursive: true });
  const movie = randomBytes(2 * 1024 * 1024 + 77);
  writeFileSync(join(dir, `${name}.mkv`), movie);
  writeFileSync(join(dir, "info.txt"), "hello");
  const t = await new Promise<{ infoHash: string; torrentFile: Uint8Array }>((resolve) =>
    (seeder as unknown as { seed: (p: string, o: object, cb: (t: { infoHash: string; torrentFile: Uint8Array }) => void) => void }).seed(
      dir,
      { announce: [] },
      resolve,
    ),
  );
  return {
    infoHash: t.infoHash,
    magnet: `magnet:?xt=urn:btih:${t.infoHash}&dn=${encodeURIComponent(name)}&x.pe=127.0.0.1:${seeder.torrentPort}`,
    torrentFile: new Uint8Array(t.torrentFile),
    movie,
    name,
  };
}

const until = async (check: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};

const newEngine = (store: TorrentStore) =>
  new TorrentEngine({ previewRoot: join(root, "preview"), discovery: "magnet-peers", metadataTimeoutMs: 15_000, store, saveEveryMs: 200 });

beforeAll(async () => {
  seeder = new WebTorrent({ dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false });
  seeder.on("error", () => {});
  await new Promise((r) => seeder.once("listening", r));
  for (const name of ["Movie One 2021", "Movie Two 2022", "Movie Three 2023", "Movie Four 2024"]) releases.push(await seed(name));

  // An "indexer": /magnet redirects to a magnet link (as Jackett and Prowlarr often do), /file serves a .torrent.
  server = createServer((req, res) => {
    if (req.url === "/magnet") res.writeHead(302, { Location: releases[2]!.magnet }).end();
    else if (req.url === "/file") res.writeHead(200, { "Content-Type": "application/x-bittorrent" }).end(Buffer.from(releases[3]!.torrentFile));
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  if (!seeder.destroyed) await new Promise<void>((r) => seeder.destroy(() => r()));
  rmSync(root, { recursive: true, force: true });
});

describe("built-in download client", { timeout: 30_000 }, () => {
  const store = new MemoryStore();
  let engine: TorrentEngine;
  let client: BuiltinClient;

  beforeAll(() => {
    engine = newEngine(store);
    client = new BuiltinClient(engine);
  });
  afterAll(() => engine.close());

  it("downloads a whole torrent into the folder, then seeds it", async () => {
    const r = releases[0]!;
    await client.add({ source: r.magnet, tags: ["hivelive", "hivelive-job1"], savePath: downloads });
    await until(async () => (await client.list({ hashes: [r.infoHash] }))[0]?.status === "SEEDING");

    const [info] = await client.list({ tag: "hivelive-job1" });
    expect(info).toMatchObject({ hash: r.infoHash, name: r.name, progress: 1, sizeBytes: r.movie.length + 5 });
    expect(info!.contentPath).toBe(join(downloads, r.infoHash, r.name));
    expect(readFileSync(join(info!.contentPath!, `${r.name}.mkv`)).equals(r.movie)).toBe(true);
    expect(readFileSync(join(info!.contentPath!, "info.txt"), "utf8")).toBe("hello");
    await until(() => store.rows.get(r.infoHash)?.progress === 1);
    expect(store.rows.get(r.infoHash)).toMatchObject({ name: r.name, paused: false, tags: ["hivelive", "hivelive-job1"] });
    expect(store.rows.get(r.infoHash)!.torrentFile).not.toBeNull();
  });

  it("pauses and resumes", async () => {
    const hash = releases[0]!.infoHash;
    await client.pause([hash]);
    expect((await client.list({ hashes: [hash] }))[0]).toMatchObject({ status: "PAUSED", progress: 1 });
    expect(store.rows.get(hash)!.paused).toBe(true);
    await client.resume([hash]);
    await until(async () => (await client.list({ hashes: [hash] }))[0]?.status === "SEEDING");
    expect(store.rows.get(hash)!.paused).toBe(false);
  });

  it("turns a torrent being streamed into a download, keeping the same torrent", async () => {
    const r = releases[1]!;
    const hash = await engine.open(r.magnet);
    const file = (await engine.videoFiles(hash))[0]!.index;
    for await (const _ of engine.read(hash, file, { start: 0, end: 10_000 })) void _;

    await client.add({ source: r.magnet, tags: ["hivelive"], savePath: downloads });
    await until(async () => (await client.list({ hashes: [hash] }))[0]?.status === "SEEDING");
    const [info] = await client.list({ hashes: [hash] });
    // It stays where streaming put it.
    expect(info!.contentPath).toBe(join(root, "preview", hash, r.name));

    await engine.release(hash);
    expect(engine.openCount()).toBe(0);
    expect(readFileSync(join(info!.contentPath!, `${r.name}.mkv`)).equals(r.movie)).toBe(true);
    expect((await client.list({ hashes: [hash] }))[0]?.status).toBe("SEEDING");
  });

  it("follows a .torrent link that redirects to a magnet, and takes .torrent files", async () => {
    await client.add({ source: `${serverUrl}/magnet`, tags: ["hivelive-job3"], savePath: downloads });
    await client.add({ source: `${serverUrl}/file`, tags: ["hivelive-job4"], savePath: downloads });
    await until(async () => (await client.list({ tag: "hivelive-job3" }))[0]?.status === "SEEDING");
    // A .torrent file carries the file list, so it's known at once (this one names no peers, so it stops there).
    await until(async () => (await client.list({ tag: "hivelive-job4" }))[0]?.status === "DOWNLOADING");
    expect((await client.list({ tag: "hivelive-job4" }))[0]).toMatchObject({ hash: releases[3]!.infoHash, name: releases[3]!.name });
    await expect(client.add({ source: `${serverUrl}/missing`, tags: [], savePath: downloads })).rejects.toThrow(/HTTP 404/);
  });

  it("removes a download, with or without its files", async () => {
    const [keep, drop] = [releases[2]!.infoHash, releases[3]!.infoHash];
    await client.remove([keep], false);
    await client.remove([drop], true);
    expect(await client.list({ hashes: [keep, drop] })).toEqual([]);
    expect(existsSync(join(downloads, keep, releases[2]!.name))).toBe(true);
    expect(existsSync(join(downloads, drop))).toBe(false);
    expect([...store.rows.keys()].sort()).toEqual([releases[0]!.infoHash, releases[1]!.infoHash].sort());
    // Unknown hashes are ignored, like the other clients.
    await expect(client.pause(["f".repeat(40)])).resolves.toBeUndefined();
  });

  it("carries on after a restart without downloading or checking anything again", async () => {
    await client.pause([releases[1]!.infoHash]);
    await engine.close();
    // Nobody to download from any more: whatever comes back must come from disk and the saved state.
    await new Promise<void>((r) => seeder.destroy(() => r()));

    engine = newEngine(store);
    client = new BuiltinClient(engine);
    expect(await engine.restore()).toBe(2);
    await until(async () => (await client.list({ hashes: [releases[0]!.infoHash] }))[0]?.status === "SEEDING", 5_000);
    const list = await client.list({});
    expect(list.map((t) => [t.hash, t.status, t.progress]).sort()).toEqual(
      [
        [releases[0]!.infoHash, "SEEDING", 1],
        [releases[1]!.infoHash, "PAUSED", 1],
      ].sort(),
    );
    expect(list.find((t) => t.hash === releases[0]!.infoHash)!.tags).toEqual(["hivelive", "hivelive-job1"]);
  });
});
