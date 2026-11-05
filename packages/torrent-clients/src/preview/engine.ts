/// <reference path="./webtorrent.d.ts" />
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { extname, join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type WebTorrent from "webtorrent";
import type { Torrent } from "webtorrent";
import { isVideoFile, mimeFor, parseRange, type PreviewFileView, type PreviewStats } from "@hivelive/shared";

export interface PreviewEngineOptions {
  /** Where partial downloads go (one folder per torrent, deleted when it's released). */
  dataRoot: string;
  /** Port for incoming peer connections; 0 picks a free one. */
  port?: number;
  /**
   * "public": DHT, trackers, peer exchange and local discovery.
   * "magnet-peers": only peers named in the magnet link (x.pe), over TCP, for tests and the mock seeder.
   */
  discovery?: "public" | "magnet-peers";
  /** How long to look for peers that have the torrent's file list. */
  metadataTimeoutMs?: number;
  log?: (message: string) => void;
}

export class PreviewEngineError extends Error {
  constructor(
    readonly code: "INVALID_TORRENT" | "NO_METADATA" | "NOT_OPEN" | "NO_SUCH_FILE",
    message: string,
  ) {
    super(message);
  }
}

export interface RangeResponse {
  status: 200 | 206 | 416;
  headers: Record<string, string | number>;
  /** null for 416 and HEAD requests. */
  body: Readable | null;
}

interface Entry {
  torrent: Torrent;
  refs: number;
  ready: Promise<void>;
}

/** At most this many [start, end] ranges in stats, so a patchy download doesn't bloat every status poll. */
const MAX_RANGES = 120;

/**
 * Streams torrents while they download (blueprint §8.1), with WebTorrent: pieces are fetched in order from
 * wherever playback reads, so the start of a video is ready within seconds. Torrents are reference-counted
 * by info hash, so two viewers of the same torrent share one download.
 *
 * Besides the reads the API sends to browsers, a token-protected HTTP server on 127.0.0.1 lets FFmpeg read
 * the same files (with ranges) when they need converting.
 */
export class PreviewEngine {
  private client: WebTorrent | null = null;
  private readonly entries = new Map<string, Entry>();
  private server: Server | null = null;
  private serverUrl: Promise<string> | null = null;
  private readonly token = randomBytes(18).toString("base64url");

  constructor(private readonly opts: PreviewEngineOptions) {}

  /**
   * WebTorrent (with its native WebRTC and uTP modules) is only loaded when the first preview starts, since
   * most servers never use it.
   */
  private async wt(): Promise<WebTorrent> {
    if (!this.client) {
      const { default: WebTorrentClient } = await import("webtorrent");
      if (this.client) return this.client;
      const open = (this.opts.discovery ?? "public") === "public";
      const port = this.opts.port || (open ? await freePort() : 0);
      if (this.client) return this.client;
      this.client = new WebTorrentClient({
        torrentPort: port,
        dht: open,
        tracker: open,
        lsd: open,
        utPex: open,
        // Local-only mode talks to known peers over TCP: WebTorrent tries uTP first and is slow to give up on it.
        utp: open,
        natUpnp: false, // don't open router ports behind the user's back
        natPmp: false,
      });
      // An unhandled "error" event would take the whole API down. (A uTP port that can't be bound also lands
      // here; WebTorrent carries on over TCP.)
      this.client.on("error", (err: Error) => this.opts.log?.(`Torrent engine: ${err.message}`));
    }
    return this.client;
  }

  /**
   * Adds a torrent (a magnet link or .torrent file), or reuses it if it's already open, and waits for its
   * file list. Every successful open must be paired with release().
   */
  async open(source: string | Uint8Array): Promise<string> {
    let infoHash: string;
    try {
      const { default: parseTorrent } = await import("parse-torrent");
      ({ infoHash } = await parseTorrent(source));
    } catch {
      throw new PreviewEngineError("INVALID_TORRENT", "That isn't a valid magnet link or torrent file.");
    }

    const client = await this.wt();
    let entry = this.entries.get(infoHash);
    if (!entry) {
      const torrent = client.add(source, {
        path: join(this.opts.dataRoot, infoHash),
        deselect: true, // only what's watched downloads
        destroyStoreOnDestroy: true,
      });
      const timeoutMs = this.opts.metadataTimeoutMs ?? 90_000;
      const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new PreviewEngineError("NO_METADATA", "Couldn't find anyone sharing this torrent. It may have no seeders right now.")),
          timeoutMs,
        );
        torrent.once("ready", () => {
          clearTimeout(timer);
          resolve();
        });
        torrent.once("error", (err: Error) => {
          clearTimeout(timer);
          reject(new PreviewEngineError("INVALID_TORRENT", err.message));
        });
      });
      ready.catch(() => {}); // handled by whoever awaits it
      torrent.on("error", (err: Error) => this.opts.log?.(`Torrent ${infoHash}: ${err.message}`));
      entry = { torrent, refs: 0, ready };
      this.entries.set(infoHash, entry);
    }

    entry.refs++;
    try {
      await entry.ready;
    } catch (err) {
      await this.release(infoHash);
      throw err;
    }
    return infoHash;
  }

  /** Done with a torrent: when nobody else has it open, it stops and its partial download is deleted. */
  async release(infoHash: string): Promise<void> {
    const entry = this.entries.get(infoHash);
    if (!entry) return;
    entry.refs--;
    if (entry.refs > 0) return;
    this.entries.delete(infoHash);
    await new Promise<void>((resolve) => entry.torrent.destroy({ destroyStore: true }, () => resolve()));
    await rm(join(this.opts.dataRoot, infoHash), { recursive: true, force: true }).catch(() => {});
  }

  private torrent(infoHash: string): Torrent {
    const entry = this.entries.get(infoHash);
    if (!entry?.torrent.ready || entry.torrent.destroyed) throw new PreviewEngineError("NOT_OPEN", "That torrent isn't open");
    return entry.torrent;
  }

  private file(infoHash: string, fileIndex: number) {
    const file = this.torrent(infoHash).files[fileIndex];
    if (!file) throw new PreviewEngineError("NO_SUCH_FILE", "No such file in this torrent");
    return file;
  }

  name(infoHash: string): string {
    return this.torrent(infoHash).name;
  }

  /** The torrent's video files, largest first (so the main feature comes before samples and extras). */
  videoFiles(infoHash: string): PreviewFileView[] {
    return this.torrent(infoHash)
      .files.map((f, index) => ({ index, name: f.path.replace(/\\/g, "/"), sizeBytes: f.length }))
      .filter((f) => isVideoFile(f.name))
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
  }

  /** Downloads this file in order in the background (reads still jump the queue), and nothing else. */
  select(infoHash: string, fileIndex: number): void {
    const torrent = this.torrent(infoHash);
    this.file(infoHash, fileIndex);
    torrent.files.forEach((f, i) => i !== fileIndex && f.deselect());
    torrent.files[fileIndex]!.select();
  }

  /** Reads part of a file, waiting for pieces as needed; stopping the stream cancels what's left. */
  read(infoHash: string, fileIndex: number, range?: { start: number; end: number }): Readable {
    return this.file(infoHash, fileIndex).createReadStream(range);
  }

  /** Status, body and headers for an HTTP request for a file, honouring Range (blueprint §8.3). */
  respond(infoHash: string, fileIndex: number, rangeHeader: string | undefined, head = false): RangeResponse {
    const file = this.file(infoHash, fileIndex);
    const size = file.length;
    const headers: Record<string, string | number> = {
      "Accept-Ranges": "bytes",
      "Content-Type": mimeFor(extname(file.name).slice(1)),
    };
    const range = parseRange(rangeHeader, size);
    if (range.kind === "unsatisfiable") return { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` }, body: null };
    if (range.kind === "full") {
      return { status: 200, headers: { ...headers, "Content-Length": size }, body: head ? null : this.read(infoHash, fileIndex) };
    }
    const { start, end } = range;
    return {
      status: 206,
      headers: { ...headers, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}` },
      body: head ? null : this.read(infoHash, fileIndex, { start, end }),
    };
  }

  stats(infoHash: string, fileIndex: number): PreviewStats {
    const torrent = this.torrent(infoHash);
    const file = this.file(infoHash, fileIndex);
    const pl = torrent.pieceLength;
    const runs: Array<[number, number]> = [];
    if (file.length > 0 && torrent.bitfield) {
      const first = Math.floor(file.offset / pl);
      const last = Math.floor((file.offset + file.length - 1) / pl);
      for (let i = first; i <= last; i++) {
        if (!torrent.bitfield.get(i)) continue;
        const start = Math.max(0, i * pl - file.offset);
        const end = Math.min(file.length, (i + 1) * pl - file.offset);
        const prev = runs.at(-1);
        if (prev && prev[1] >= start) prev[1] = end;
        else runs.push([start, end]);
      }
    }
    return {
      sizeBytes: file.length,
      downloadedBytes: file.downloaded,
      progress: file.progress,
      downloadSpeed: Math.round(torrent.downloadSpeed),
      uploadSpeed: Math.round(torrent.uploadSpeed),
      peers: torrent.numPeers,
      ranges: simplify(runs, file.length).map(([s, e]) => [s / file.length, e / file.length]),
      done: file.done,
    };
  }

  /** A URL FFmpeg can read the file from (127.0.0.1 only, with a secret token in the path). */
  async localUrl(infoHash: string, fileIndex: number): Promise<string> {
    this.file(infoHash, fileIndex);
    this.serverUrl ??= new Promise((resolve, reject) => {
      const server = createServer((req, res) => void this.serveLocal(req, res));
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
      this.server = server;
    });
    return `${await this.serverUrl}/${this.token}/${infoHash}/${fileIndex}`;
  }

  private async serveLocal(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const [, token, infoHash, index] = (req.url ?? "").split("/");
    if (token !== this.token || !infoHash || !/^\d+$/.test(index ?? "") || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404).end();
      return;
    }
    let r: RangeResponse;
    try {
      r = this.respond(infoHash, Number(index), req.headers.range, req.method === "HEAD");
    } catch {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(r.status, r.headers);
    if (!r.body) {
      res.end();
      return;
    }
    // FFmpeg hangs up when it seeks; that cancels the read.
    await pipeline(r.body, res).catch(() => {});
  }

  /** Torrents currently open (for tests and status). */
  openCount(): number {
    return this.entries.size;
  }

  async close(): Promise<void> {
    await Promise.all([...this.entries.keys()].map(async (h) => {
      const entry = this.entries.get(h);
      if (entry) entry.refs = 1;
      await this.release(h);
    }));
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
    this.serverUrl = null;
    const client = this.client;
    this.client = null;
    if (client && !client.destroyed) await new Promise<void>((resolve) => client.destroy(() => resolve()));
  }
}

/**
 * A port free for both TCP and UDP. WebTorrent listens on TCP and then binds uTP (UDP) to the same number;
 * Windows reserves many UDP ports, so a random TCP port often can't be used for uTP.
 */
async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const tcp = createTcpServer();
    const port = await new Promise<number>((resolve) => {
      tcp.once("error", () => resolve(0));
      tcp.listen(0, () => resolve((tcp.address() as AddressInfo).port));
    });
    const udpFree =
      port > 0 &&
      (await new Promise<boolean>((resolve) => {
        const udp = createSocket("udp4");
        udp.once("error", () => {
          udp.close();
          resolve(false);
        });
        udp.bind(port, () => udp.close(() => resolve(true)));
      }));
    await new Promise<void>((resolve) => tcp.close(() => resolve()));
    if (udpFree) return port;
  }
  return 0; // let WebTorrent pick; uTP may be unavailable
}

/** Merges ranges separated by tiny gaps until there are few enough to send. */
function simplify(runs: Array<[number, number]>, total: number): Array<[number, number]> {
  let out = runs;
  let gap = total / 1000;
  while (out.length > MAX_RANGES) {
    const merged: Array<[number, number]> = [];
    for (const r of out) {
      const prev = merged.at(-1);
      if (prev && r[0] - prev[1] <= gap) prev[1] = r[1];
      else merged.push([r[0], r[1]]);
    }
    out = merged;
    gap *= 2;
  }
  return out;
}
