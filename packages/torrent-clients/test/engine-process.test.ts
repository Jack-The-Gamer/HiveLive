import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebTorrent from "webtorrent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EngineProcess, TorrentEngine, TorrentEngineError, type SavedTorrent, type TorrentStore } from "../src/engine/index.js";

// The kill switch (suspend/wake) and the engine in its own process (addendum 3). Binding to a real connection
// and the kill switch reacting to it going down are tested on Linux in Docker (test/vpn).

const root = mkdtempSync(join(tmpdir(), "hl-engine-process-"));
const downloads = join(root, "downloads");

let seeder: WebTorrent;
const releases: { infoHash: string; magnet: string; movie: Buffer; name: string }[] = [];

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

async function seed(name: string) {
  const dir = join(root, "seed", name);
  mkdirSync(dir, { recursive: true });
  const movie = randomBytes(1024 * 1024 + 33);
  writeFileSync(join(dir, `${name}.mkv`), movie);
  const t = await new Promise<{ infoHash: string }>((resolve) =>
    (seeder as unknown as { seed: (p: string, o: object, cb: (t: { infoHash: string }) => void) => void }).seed(dir, { announce: [] }, resolve),
  );
  releases.push({
    infoHash: t.infoHash,
    magnet: `magnet:?xt=urn:btih:${t.infoHash}&dn=${encodeURIComponent(name)}&x.pe=127.0.0.1:${seeder.torrentPort}`,
    movie,
    name,
  });
}

const until = async (check: () => boolean | Promise<boolean>, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 100));
  }
};

const options = (store: TorrentStore) => ({
  previewRoot: join(root, "preview"),
  discovery: "magnet-peers" as const,
  metadataTimeoutMs: 15_000,
  store,
  saveEveryMs: 200,
});

beforeAll(async () => {
  seeder = new WebTorrent({ dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false });
  seeder.on("error", () => {});
  await new Promise((r) => seeder.once("listening", r));
  for (const name of ["Kill Switch 2020", "Child One 2021", "Child Two 2022"]) await seed(name);
}, 60_000);

afterAll(async () => {
  if (!seeder.destroyed) await new Promise<void>((r) => seeder.destroy(() => r()));
  rmSync(root, { recursive: true, force: true });
});

describe("kill switch (TorrentEngine.suspend/wake)", { timeout: 30_000 }, () => {
  it("stops everything, shows downloads as paused without failing them, and carries on after wake", async () => {
    const store = new MemoryStore();
    const engine = new TorrentEngine(options(store));
    const r = releases[0]!;
    try {
      await engine.suspend("The network connection is down");
      // Added while suspended: saved, not started.
      await engine.addDownload({ source: r.magnet, path: downloads, tags: ["hivelive"] });
      const [info] = await engine.downloads();
      expect(info).toMatchObject({ infoHash: r.infoHash, state: "paused", suspended: true, error: null, peers: 0 });
      expect(store.rows.get(r.infoHash)?.paused).toBe(false);
      expect(await engine.status()).toMatchObject({ suspended: "The network connection is down", port: null, downloads: 1 });
      await expect(engine.open(r.magnet)).rejects.toMatchObject({ code: "SUSPENDED" });

      await engine.wake();
      await until(async () => (await engine.downloads())[0]?.state === "seeding");
      const done = (await engine.downloads())[0]!;
      expect(done.progress).toBe(1);
      expect(readFileSync(join(done.contentPath!, `${r.name}.mkv`)).equals(r.movie)).toBe(true);
      expect((await engine.status()).suspended).toBeNull();

      // Suspended while seeding: it stops (paused, still not failed), and someone's pause survives a wake.
      await engine.suspend("down again");
      expect((await engine.downloads())[0]).toMatchObject({ state: "paused", suspended: true, peers: 0 });
      await engine.pause(r.infoHash);
      await engine.wake();
      expect((await engine.downloads())[0]).toMatchObject({ state: "paused", suspended: false });
      await engine.resume(r.infoHash);
      await until(async () => (await engine.downloads())[0]?.state === "seeding");
    } finally {
      await engine.close();
    }
  });
});

describe("EngineProcess", { timeout: 60_000 }, () => {
  const store = new MemoryStore();

  it("downloads, saves through the parent's store, streams over HTTP, and restores after a restart", async () => {
    let engine = new EngineProcess(options(store));
    const r = releases[1]!;
    try {
      expect(await engine.restore()).toBe(0);
      await engine.addDownload({ source: r.magnet, path: downloads, tags: ["hivelive", "hivelive-job9"] });
      await until(async () => (await engine.downloads())[0]?.state === "seeding");
      await until(() => store.rows.get(r.infoHash)?.progress === 1);
      expect(store.rows.get(r.infoHash)).toMatchObject({ name: r.name, tags: ["hivelive", "hivelive-job9"] });
      // Bytes survive IPC (structured clone).
      expect(store.rows.get(r.infoHash)!.torrentFile).toBeInstanceOf(Uint8Array);

      // Streaming the same torrent: files, a byte range through the engine's loopback server, stats.
      expect(await engine.open(r.magnet)).toBe(r.infoHash);
      const [file] = await engine.videoFiles(r.infoHash);
      const res = await engine.respond(r.infoHash, file!.index, "bytes=1000-1999");
      expect(res.status).toBe(206);
      expect(res.headers["content-range"]).toBe(`bytes 1000-1999/${r.movie.length}`);
      const chunks: Buffer[] = [];
      for await (const c of res.body!) chunks.push(c as Buffer);
      expect(Buffer.concat(chunks).equals(r.movie.subarray(1000, 2000))).toBe(true);
      expect((await engine.respond(r.infoHash, file!.index, undefined, true)).body).toBeNull();
      expect((await engine.stats(r.infoHash, file!.index)).done).toBe(true);
      await engine.release(r.infoHash);

      // Errors keep their codes across the process boundary.
      const err = await engine.pause("f".repeat(40)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TorrentEngineError);
      expect(err).toMatchObject({ code: "NOT_FOUND" });
      expect(await engine.status()).toMatchObject({ network: null, suspended: null, downloads: 1 });

      await engine.close();
      engine = new EngineProcess(options(store));
      expect(await engine.restore()).toBe(1);
      await until(async () => (await engine.downloads())[0]?.state === "seeding");
    } finally {
      await engine.close();
    }
  });

  it("with its connection missing: suspended from the start, and carries on when the setting is cleared", async () => {
    const r = releases[2]!;
    const engine = new EngineProcess({ ...options(new MemoryStore()), network: "hivelive-no-such-connection" });
    try {
      await engine.restore();
      await engine.addDownload({ source: r.magnet, path: downloads, tags: [] });
      const status = await engine.status();
      expect(status.network).toEqual({ name: "hivelive-no-such-connection", address: null, up: false });
      expect(status.suspended).toMatch(/hivelive-no-such-connection.*down/);
      expect((await engine.downloads())[0]).toMatchObject({ state: "paused", suspended: true, peers: 0 });
      await expect(engine.open(r.magnet)).rejects.toMatchObject({ code: "SUSPENDED" });

      await engine.setNetwork(null);
      await until(async () => (await engine.downloads())[0]?.state === "seeding");
      expect((await engine.status()).network).toBeNull();
    } finally {
      await engine.close();
    }
  });
});
