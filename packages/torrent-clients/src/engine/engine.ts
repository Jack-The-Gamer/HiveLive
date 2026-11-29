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

/** A download in the built-in client, as saved between restarts (TorrentStore). */
export interface SavedTorrent {
  infoHash: string;
  /** What it was added from: a magnet link, or a .torrent file's bytes. */
  source: string | Uint8Array;
  /** The .torrent file once known, so a restart needn't fetch the metadata from peers again. */
  torrentFile: Uint8Array | null;
  name: string;
  /** Folder handed to WebTorrent; the torrent's own folder (or single file) is inside it. */
  path: string;
  sizeBytes: number;
  progress: number;
  /** Pieces already on disk, so a restart doesn't re-check them. */
  bitfield: Uint8Array | null;
  paused: boolean;
  uploadedBytes: number;
  tags: string[];
}

/** Where the built-in client keeps its downloads between restarts (a database table in HiveLive). */
export interface TorrentStore {
  all(): Promise<SavedTorrent[]>;
  save(torrent: SavedTorrent): Promise<void>;
  remove(infoHash: string): Promise<void>;
}

export interface TorrentEngineOptions {
  /** Where streams that aren't downloads keep their pieces (one folder per torrent, deleted when released). */
  previewRoot: string;
  /** Port for incoming peer connections; 0 picks a free one. */
  port?: number;
  /**
   * "public": DHT, trackers, peer exchange and local discovery.
   * "magnet-peers": only peers named in the magnet link (x.pe), over TCP, for tests and the mock seeder.
   */
  discovery?: "public" | "magnet-peers";
  /** How long a stream waits to find peers that have the torrent's file list. */
  metadataTimeoutMs?: number;
  /** Saves downloads so they survive restarts. Without it, downloads only last as long as the process. */
  store?: TorrentStore;
  /** How often a running download's progress is saved. Default 30s. */
  saveEveryMs?: number;
  /**
   * The process's networking is pinned to one connection (bind.ts, addendum 3): switch off what can't be pinned
   * from JavaScript (native uTP, WebRTC peers, LAN multicast discovery).
   */
  bound?: boolean;
  /** Ask the router to forward the incoming peer port. Off unless someone turns it on. */
  mapPort?: boolean;
  /** A download's progress changed (throttled). */
  onDownload?: (info: DownloadInfo) => void;
  log?: (message: string) => void;
}

/** What the engine reports about itself (Settings → Download client's network status). */
export interface EngineStatus {
  /** The connection torrents are bound to (EngineProcess), or null for any. */
  network: { name: string; address: string | null; up: boolean } | null;
  /** Why everything is stopped (the kill switch), or null while running. */
  suspended: string | null;
  /** When it was suspended (ISO). */
  suspendedAt: string | null;
  /** The port peers can connect to, once WebTorrent is listening. */
  port: number | null;
  downloads: number;
  streams: number;
}

/** The engine's interface as HiveLive uses it: in this process (TorrentEngine) or another (EngineProcess). */
export interface EngineApi {
  open(source: string | Uint8Array): Promise<string>;
  release(infoHash: string): Promise<void>;
  name(infoHash: string): Promise<string>;
  videoFiles(infoHash: string): Promise<PreviewFileView[]>;
  select(infoHash: string, fileIndex: number): Promise<void>;
  stats(infoHash: string, fileIndex: number): Promise<PreviewStats>;
  respond(infoHash: string, fileIndex: number, rangeHeader: string | undefined, head?: boolean): Promise<RangeResponse>;
  localUrl(infoHash: string, fileIndex: number): Promise<string>;
  restore(): Promise<number>;
  addDownload(input: { source: string | Uint8Array; path: string; tags: string[] }): Promise<string>;
  downloads(): Promise<DownloadInfo[]>;
  pause(infoHash: string): Promise<void>;
  resume(infoHash: string): Promise<void>;
  remove(infoHash: string, deleteFiles: boolean): Promise<void>;
  setLimits(limits: { downloadBytesPerSec: number | null; uploadBytesPerSec: number | null }): Promise<void>;
  /** Turn router port mapping on or off. A running engine applies it by starting again. */
  setMapPort(on: boolean): Promise<void>;
  /** Fires when a download's progress changes, at most about once a second. */
  onDownload(listener: (info: DownloadInfo) => void): () => void;
  /**
   * Whether the public DHT currently has any peer for this torrent. Peer addresses are discarded.
   * True when this engine has no DHT, so a check it can't make doesn't skip playback.
   */
  swarmPresent(infoHash: string): Promise<boolean>;
  status(): Promise<EngineStatus>;
  close(): Promise<void>;
}

export class TorrentEngineError extends Error {
  constructor(
    readonly code: "INVALID_TORRENT" | "NO_METADATA" | "NOT_OPEN" | "NO_SUCH_FILE" | "NOT_FOUND" | "SUSPENDED",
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

/** A download's state, as the built-in client reports it. */
export interface DownloadInfo {
  infoHash: string;
  name: string;
  /** "metadata" (finding the file list), "downloading", "seeding", "paused" or "error". */
  state: "metadata" | "downloading" | "seeding" | "paused" | "error";
  error: string | null;
  /** Paused by the kill switch (the engine is suspended), not by anyone. */
  suspended: boolean;
  progress: number;
  sizeBytes: number;
  downloadSpeed: number;
  uploadSpeed: number;
  /** Seconds, or null when unknown. */
  eta: number | null;
  uploadedBytes: number;
  peers: number;
  /** The torrent's folder or single file on disk, once its name is known. */
  contentPath: string | null;
  tags: string[];
}

interface Download {
  saved: SavedTorrent;
  error: string | null;
  /** Bytes uploaded in earlier runs; WebTorrent's own count starts at 0 each time. */
  uploadedBefore: number;
}

interface Entry {
  infoHash: string;
  /** The running WebTorrent torrent; null while a download is paused (or before it starts). */
  torrent: Torrent | null;
  /** People streaming it right now. */
  refs: number;
  download: Download | null;
  /** Folder handed to WebTorrent. */
  dataPath: string;
  /** Streams that aren't downloads: delete the pieces when the last viewer leaves. */
  deleteOnRelease: boolean;
  /** Saves happen one at a time per torrent, in order. */
  saving: Promise<void>;
}

/** At most this many [start, end] ranges in stats, so a patchy download doesn't bloat every status poll. */
const MAX_RANGES = 120;

/**
 * HiveLive's BitTorrent engine (WebTorrent), shared by streaming and the built-in download client.
 *
 * - **Streaming** (blueprint §8.1): pieces are fetched in order from wherever playback reads, so the start of a
 *   video is ready within seconds. Streams are reference-counted by info hash, so two viewers share one torrent.
 *   A token-protected HTTP server on 127.0.0.1 lets FFmpeg read the same files when they need converting.
 * - **Downloads**: whole torrents, saved to a folder, seeded when done, paused and resumed, and restored after a
 *   restart from the TorrentStore (with their piece maps, so nothing is downloaded or checked twice).
 *
 * A torrent can be both: "Add to library" on a stream turns that same torrent into a download.
 */
export class TorrentEngine implements EngineApi {
  private client: WebTorrent | null = null;
  private loading: Promise<WebTorrent> | null = null;
  private readonly entries = new Map<string, Entry>();
  private server: Server | null = null;
  private serverUrl: Promise<string> | null = null;
  private readonly token = randomBytes(18).toString("base64url");
  private limits = { downloadBytesPerSec: -1, uploadBytesPerSec: -1 };
  private mapPort: boolean;
  private readonly downloadListeners = new Set<(info: DownloadInfo) => void>();
  private saver: NodeJS.Timeout | null = null;
  private closed = false;
  private suspendedFor: string | null = null;
  private suspendedAt: string | null = null;

  constructor(private readonly opts: TorrentEngineOptions) {
    this.mapPort = opts.mapPort === true;
  }

  private log(message: string) {
    this.opts.log?.(message);
  }

  /** WebTorrent (with its native WebRTC and uTP modules) is only loaded once something needs it. */
  private wt(): Promise<WebTorrent> {
    if (this.client) return Promise.resolve(this.client);
    this.loading ??= (async () => {
      const { default: WebTorrentClient } = await import("webtorrent");
      const open = (this.opts.discovery ?? "public") === "public";
      const bound = this.opts.bound === true;
      const port = this.opts.port || (open && !bound ? await freePort() : 0);
      // WebRTC peers find addresses on every interface: never while bound (the tracker client honours wrtc: false).
      if (bound) delete (globalThis as { WRTC?: unknown }).WRTC;
      const client = new WebTorrentClient({
        torrentPort: port,
        dht: open,
        tracker: open ? (bound ? ({ wrtc: false } as unknown as boolean) : true) : false,
        // Multicast on the LAN, outside the VPN.
        lsd: open && !bound,
        utPex: open,
        // Local-only mode talks to known peers over TCP: WebTorrent tries uTP first and is slow to give up on it.
        // uTP is a native module the binding can't reach.
        utp: open && !bound,
        // Off unless Settings asks: mapping a port opens it on the router.
        natUpnp: this.mapPort,
        natPmp: this.mapPort,
        downloadLimit: this.limits.downloadBytesPerSec,
        uploadLimit: this.limits.uploadBytesPerSec,
      });
      // An unhandled "error" event would take the whole process down. (A uTP port that can't be bound also lands
      // here; WebTorrent carries on over TCP.)
      client.on("error", (err: Error) => this.log(`Torrent engine: ${err.message}`));
      this.client = client;
      return client;
    })();
    return this.loading;
  }

  private static async infoHashOf(source: string | Uint8Array): Promise<string> {
    try {
      const { default: parseTorrent } = await import("parse-torrent");
      return (await parseTorrent(source)).infoHash.toLowerCase();
    } catch {
      throw new TorrentEngineError("INVALID_TORRENT", "That isn't a valid magnet link or torrent file.");
    }
  }

  /** Starts WebTorrent on an entry's torrent (streams start with nothing selected; downloads with everything). */
  private async start(entry: Entry, source: string | Uint8Array): Promise<Torrent> {
    if (this.suspendedFor) throw new TorrentEngineError("SUSPENDED", this.suspendedFor);
    const client = await this.wt();
    if (entry.torrent && !entry.torrent.destroyed) return entry.torrent;
    const download = entry.download;
    const torrent = client.add(source, {
      path: entry.dataPath,
      deselect: !download,
      destroyStoreOnDestroy: false, // deleting is always explicit (release/remove)
      ...(download?.saved.bitfield ? { bitfield: download.saved.bitfield } : {}),
    });
    entry.torrent = torrent;
    // Restarted from its .torrent file (which has no peers): keep the peers its magnet link named (x.pe).
    const magnet = download?.saved.source;
    if (typeof magnet === "string" && source !== magnet) {
      const peers = magnetPeers(magnet);
      if (peers.length) torrent.once("infoHash", () => peers.forEach((p) => !torrent.destroyed && torrent.addPeer(p)));
    }
    torrent.on("error", (err: Error) => {
      this.log(`Torrent ${entry.infoHash}: ${err.message}`);
      if (entry.download) entry.download.error = err.message;
      if (entry.torrent === torrent) entry.torrent = null;
    });
    torrent.once("ready", () => {
      if (!entry.download) return;
      // A stream that became a download before its file list arrived still has nothing selected.
      selectAll(torrent);
      void this.save(entry);
    });
    torrent.once("done", () => {
      if (entry.download) void this.save(entry);
    });
    this.watch(entry, torrent);
    return torrent;
  }

  /** Tells listeners a download moved, at most once a second, and immediately when it finishes. */
  private watch(entry: Entry, torrent: Torrent): void {
    let last = 0;
    const emit = (force = false) => {
      if (!entry.download || entry.torrent !== torrent) return;
      const now = Date.now();
      if (!force && now - last < 1000) return;
      last = now;
      const info = this.info(entry, entry.download);
      this.opts.onDownload?.(info);
      for (const listener of this.downloadListeners) listener(info);
    };
    torrent.on("download", () => emit());
    torrent.on("upload", () => emit());
    torrent.once("done", () => emit(true));
  }

  /** Stops WebTorrent on an entry's torrent, keeping (or deleting) its files. */
  private async stop(entry: Entry, deleteFiles: boolean): Promise<void> {
    const torrent = entry.torrent;
    entry.torrent = null;
    if (torrent && !torrent.destroyed) {
      await new Promise<void>((resolve) => torrent.destroy({ destroyStore: false }, () => resolve()));
    }
    if (deleteFiles) await rm(entry.dataPath, { recursive: true, force: true }).catch(() => {});
  }

  private ensureSaver() {
    if (this.saver || !this.opts.store) return;
    this.saver = setInterval(() => {
      for (const entry of this.entries.values()) {
        if (entry.download && entry.torrent?.ready && !entry.torrent.done) void this.save(entry);
      }
    }, this.opts.saveEveryMs ?? 30_000);
    this.saver.unref();
  }

  /** Copies a running torrent's progress into its saved record. */
  private snapshot(entry: Entry): SavedTorrent | null {
    const download = entry.download;
    if (!download) return null;
    const t = entry.torrent;
    const s = download.saved;
    if (t && !t.destroyed && t.ready) {
      s.name = t.name;
      s.sizeBytes = t.length;
      s.progress = t.progress;
      s.uploadedBytes = download.uploadedBefore + t.uploaded;
      if (t.torrentFile) s.torrentFile = new Uint8Array(t.torrentFile);
      if (t.bitfield) s.bitfield = new Uint8Array(t.bitfield.buffer);
    }
    return s;
  }

  /** Saves a download's state (queued behind any save already running for it). */
  private save(entry: Entry): Promise<void> {
    const store = this.opts.store;
    const saved = this.snapshot(entry);
    if (!store || !saved) return entry.saving;
    const copy: SavedTorrent = { ...saved, tags: [...saved.tags] };
    entry.saving = entry.saving
      .then(() => (entry.download ? store.save(copy) : undefined))
      .catch((err: Error) => this.log(`Couldn't save torrent ${entry.infoHash}: ${err.message}`));
    return entry.saving;
  }

  // ---- streaming ----

  /**
   * Opens a torrent for streaming (a magnet link or .torrent file), or reuses it if it's already open or being
   * downloaded, and waits for its file list. Every successful open must be paired with release().
   */
  async open(source: string | Uint8Array): Promise<string> {
    const infoHash = await TorrentEngine.infoHashOf(source);
    let entry = this.entries.get(infoHash);
    if (!entry) {
      entry = this.newEntry(infoHash, join(this.opts.previewRoot, infoHash), null, true);
      this.entries.set(infoHash, entry);
    }
    entry.refs++;
    try {
      const torrent = entry.torrent && !entry.torrent.destroyed
        ? entry.torrent
        : await this.start(entry, entry.download?.saved.torrentFile ?? entry.download?.saved.source ?? source);
      await whenReady(torrent, this.opts.metadataTimeoutMs ?? 90_000);
    } catch (err) {
      await this.release(infoHash);
      throw err;
    }
    return infoHash;
  }

  /** Done streaming a torrent: when nobody else is and it isn't a download, it stops and its pieces are deleted. */
  async release(infoHash: string): Promise<void> {
    const entry = this.entries.get(infoHash);
    if (!entry) return;
    entry.refs = Math.max(0, entry.refs - 1);
    if (entry.refs > 0) return;
    if (entry.download) {
      if (entry.download.saved.paused) await this.stop(entry, false);
      return;
    }
    this.entries.delete(infoHash);
    await this.stop(entry, entry.deleteOnRelease);
  }

  private torrent(infoHash: string): Torrent {
    const t = this.entries.get(infoHash)?.torrent;
    if (!t?.ready || t.destroyed) throw new TorrentEngineError("NOT_OPEN", "That torrent isn't open");
    return t;
  }

  private file(infoHash: string, fileIndex: number) {
    const file = this.torrent(infoHash).files[fileIndex];
    if (!file) throw new TorrentEngineError("NO_SUCH_FILE", "No such file in this torrent");
    return file;
  }

  async name(infoHash: string): Promise<string> {
    return this.torrent(infoHash).name;
  }

  /** The torrent's video files, largest first (so the main feature comes before samples and extras). */
  async videoFiles(infoHash: string): Promise<PreviewFileView[]> {
    return this.torrent(infoHash)
      .files.map((f, index) => ({ index, name: f.path.replace(/\\/g, "/"), sizeBytes: f.length }))
      .filter((f) => isVideoFile(f.name))
      .sort((a, b) => b.sizeBytes - a.sizeBytes);
  }

  /** Downloads this file in order in the background (reads still jump the queue); for a stream, nothing else. */
  async select(infoHash: string, fileIndex: number): Promise<void> {
    const torrent = this.torrent(infoHash);
    this.file(infoHash, fileIndex);
    // A download already wants every file; don't drop the others.
    if (!this.entries.get(infoHash)?.download) torrent.files.forEach((f, i) => i !== fileIndex && f.deselect());
    torrent.files[fileIndex]!.select();
  }

  /** Reads part of a file, waiting for pieces as needed; stopping the stream cancels what's left. */
  read(infoHash: string, fileIndex: number, range?: { start: number; end: number }): Readable {
    return this.file(infoHash, fileIndex).createReadStream(range);
  }

  /** Status, body and headers for an HTTP request for a file, honouring Range (blueprint §8.3). */
  async respond(infoHash: string, fileIndex: number, rangeHeader: string | undefined, head = false): Promise<RangeResponse> {
    return this.respondNow(infoHash, fileIndex, rangeHeader, head);
  }

  private respondNow(infoHash: string, fileIndex: number, rangeHeader: string | undefined, head = false): RangeResponse {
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

  async stats(infoHash: string, fileIndex: number): Promise<PreviewStats> {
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
      r = this.respondNow(infoHash, Number(index), req.headers.range, req.method === "HEAD");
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

  /** Torrents being streamed right now (for tests and status). */
  openCount(): number {
    return [...this.entries.values()].filter((e) => e.refs > 0).length;
  }

  // ---- downloads (the built-in client) ----

  private newEntry(infoHash: string, dataPath: string, download: Download | null, deleteOnRelease: boolean): Entry {
    return { infoHash, torrent: null, refs: 0, download, dataPath, deleteOnRelease, saving: Promise.resolve() };
  }

  /** Brings back the downloads saved before the last shutdown. Call once, before using the downloads below. */
  async restore(): Promise<number> {
    const store = this.opts.store;
    if (!store) return 0;
    const saved = await store.all();
    for (const s of saved) {
      if (this.entries.has(s.infoHash)) continue;
      const entry = this.newEntry(s.infoHash, s.path, { saved: s, error: null, uploadedBefore: s.uploadedBytes }, false);
      this.entries.set(s.infoHash, entry);
      if (!s.paused && !this.suspendedFor) {
        await this.start(entry, s.torrentFile ?? s.source).catch((err: Error) => {
          entry.download!.error = err.message;
        });
      }
    }
    if (saved.length) this.ensureSaver();
    return saved.length;
  }

  /**
   * Starts downloading a whole torrent into `path` (its own folder or file goes inside), or turns a torrent that's
   * being streamed into a download where it is. Adding one that's already a download just adds the tags.
   */
  async addDownload(input: { source: string | Uint8Array; path: string; tags: string[] }): Promise<string> {
    const infoHash = await TorrentEngine.infoHashOf(input.source);
    const existing = this.entries.get(infoHash);
    if (existing?.download) {
      const tags = existing.download.saved.tags;
      for (const tag of input.tags) if (!tags.includes(tag)) tags.push(tag);
      await this.save(existing);
      return infoHash;
    }
    const saved: SavedTorrent = {
      infoHash,
      source: input.source,
      torrentFile: typeof input.source === "string" ? null : input.source,
      name: "",
      path: existing?.dataPath ?? join(input.path, infoHash),
      sizeBytes: 0,
      progress: 0,
      bitfield: null,
      paused: false,
      uploadedBytes: 0,
      tags: [...input.tags],
    };
    const download: Download = { saved, error: null, uploadedBefore: 0 };
    let entry: Entry;
    if (existing) {
      // Being streamed: keep the same torrent and the pieces it has, and fetch the rest.
      entry = existing;
      entry.download = download;
      entry.deleteOnRelease = false;
      if (entry.torrent?.ready) selectAll(entry.torrent);
    } else {
      entry = this.newEntry(infoHash, saved.path, download, false);
      this.entries.set(infoHash, entry);
    }
    await this.save(entry);
    this.ensureSaver();
    // Suspended (the kill switch): saved now, started when the engine wakes.
    if (!this.suspendedFor && (!entry.torrent || entry.torrent.destroyed)) await this.start(entry, input.source);
    return infoHash;
  }

  private downloadEntry(infoHash: string): Entry {
    const entry = this.entries.get(infoHash.toLowerCase());
    if (!entry?.download) throw new TorrentEngineError("NOT_FOUND", "That torrent isn't in the built-in download client");
    return entry;
  }

  async downloads(): Promise<DownloadInfo[]> {
    return [...this.entries.values()].flatMap((entry) => (entry.download ? [this.info(entry, entry.download)] : []));
  }

  private info(entry: Entry, download: Download): DownloadInfo {
    const t = entry.torrent && !entry.torrent.destroyed ? entry.torrent : null;
    const s = download.saved;
    const ready = Boolean(t?.ready);
    const progress = ready ? t!.progress : s.progress;
    const name = ready ? t!.name : s.name;
    const state: DownloadInfo["state"] = download.error
      ? "error"
      : s.paused || this.suspendedFor
        ? "paused"
        : !ready
          ? "metadata"
          : progress >= 1
            ? "seeding"
            : "downloading";
    const remaining = t && ready && state === "downloading" ? t.timeRemaining : Infinity;
    return {
      infoHash: entry.infoHash,
      name: name || entry.infoHash,
      state,
      error: download.error,
      suspended: Boolean(this.suspendedFor),
      progress,
      sizeBytes: ready ? t!.length : s.sizeBytes,
      downloadSpeed: t ? Math.round(t.downloadSpeed) : 0,
      uploadSpeed: t ? Math.round(t.uploadSpeed) : 0,
      eta: Number.isFinite(remaining) ? Math.round(remaining / 1000) : null,
      uploadedBytes: download.uploadedBefore + (t?.uploaded ?? 0),
      peers: t?.numPeers ?? 0,
      contentPath: name ? join(entry.dataPath, name) : null,
      tags: [...s.tags],
    };
  }

  async pause(infoHash: string): Promise<void> {
    const entry = this.downloadEntry(infoHash);
    const s = entry.download!.saved;
    if (s.paused) return;
    this.snapshot(entry);
    s.paused = true;
    await this.save(entry);
    // Someone still streaming it keeps it running until they stop.
    if (entry.refs === 0) {
      entry.download!.uploadedBefore = s.uploadedBytes;
      await this.stop(entry, false);
    }
  }

  async resume(infoHash: string): Promise<void> {
    const entry = this.downloadEntry(infoHash);
    const download = entry.download!;
    if (!download.saved.paused && !download.error) return;
    download.saved.paused = false;
    download.error = null;
    await this.save(entry);
    // Suspended (the kill switch): it starts when the engine wakes.
    if (!this.suspendedFor && (!entry.torrent || entry.torrent.destroyed)) await this.start(entry, download.saved.torrentFile ?? download.saved.source);
  }

  async remove(infoHash: string, deleteFiles: boolean): Promise<void> {
    const entry = this.downloadEntry(infoHash);
    entry.download = null;
    await entry.saving;
    await this.opts.store?.remove(entry.infoHash);
    if (entry.refs > 0) {
      // Still being streamed: it carries on as a stream, and its files go (or stay) when the viewer leaves.
      entry.deleteOnRelease = deleteFiles;
      for (const f of entry.torrent?.ready ? entry.torrent.files : []) f.deselect();
      return;
    }
    this.entries.delete(entry.infoHash);
    await this.stop(entry, deleteFiles);
  }

  /**
   * The kill switch: stops every torrent and closes every connection (progress saved), and refuses to start any
   * until wake(). Downloads stay listed, as paused; streams end.
   */
  async suspend(reason: string): Promise<void> {
    if (this.suspendedFor) {
      this.suspendedFor = reason;
      return;
    }
    this.suspendedFor = reason;
    this.suspendedAt = new Date().toISOString();
    this.log(`Torrents suspended: ${reason}`);
    for (const entry of this.entries.values()) {
      if (entry.download) {
        await this.save(entry);
        entry.download.uploadedBefore = entry.download.saved.uploadedBytes;
      }
      // A stream stops too (its reads fail); its pieces go when its viewer releases it, as usual.
      await this.stop(entry, false);
    }
    // Every socket goes with the client (listening, DHT, trackers); a new one starts on wake.
    const client = this.client ?? (this.loading ? await this.loading.catch(() => null) : null);
    this.client = null;
    this.loading = null;
    if (client && !client.destroyed) await new Promise<void>((resolve) => client.destroy(() => resolve()));
  }

  /** Back from the kill switch: downloads that weren't paused by someone start again. */
  async wake(): Promise<void> {
    if (!this.suspendedFor) return;
    this.suspendedFor = null;
    this.suspendedAt = null;
    this.log("Torrents resumed");
    for (const entry of this.entries.values()) {
      const download = entry.download;
      if (!download || download.saved.paused || (entry.torrent && !entry.torrent.destroyed)) continue;
      await this.start(entry, download.saved.torrentFile ?? download.saved.source).catch((err: Error) => {
        download.error = err.message;
      });
    }
  }

  async swarmPresent(infoHash: string): Promise<boolean> {
    if (this.closed) return false;
    if (this.suspendedFor) throw new TorrentEngineError("SUSPENDED", this.suspendedFor);
    const hash = infoHash.toLowerCase();
    const client = await this.wt();
    const held = client.torrents.find((torrent) => torrent.infoHash === hash);
    if (held && held.numPeers > 0) return true;
    const dht = client.dht;
    if (!dht) return true;
    return await new Promise<boolean>((resolve) => {
      let found = false;
      let settled = false;
      const finish = (present: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        dht.removeListener("peer", onPeer);
        resolve(present);
      };
      // The address is only used to notice that someone exists. It is not kept.
      const onPeer = (_peer: { host: string; port: number }, fromHash: Uint8Array | string) => {
        const got = typeof fromHash === "string" ? fromHash.toLowerCase() : Buffer.from(fromHash).toString("hex");
        if (got === hash) found = true;
      };
      const timer = setTimeout(() => finish(found), 8_000);
      dht.on("peer", onPeer);
      dht.lookup(hash, () => finish(found));
    });
  }

  async status(): Promise<EngineStatus> {
    const entries = [...this.entries.values()];
    return {
      network: null,
      suspended: this.suspendedFor,
      suspendedAt: this.suspendedAt,
      port: this.client && !this.client.destroyed ? this.client.torrentPort || null : null,
      downloads: entries.filter((e) => e.download).length,
      streams: entries.filter((e) => e.refs > 0).length,
    };
  }

  async setMapPort(on: boolean): Promise<void> {
    if (this.mapPort === on) return;
    this.mapPort = on;
    if (this.client) this.log("Router port mapping applies the next time the torrent engine starts.");
  }

  onDownload(listener: (info: DownloadInfo) => void): () => void {
    this.downloadListeners.add(listener);
    return () => {
      this.downloadListeners.delete(listener);
    };
  }

  /** Speed limits for everything the engine does, in bytes per second; null = unlimited. */
  async setLimits(limits: { downloadBytesPerSec: number | null; uploadBytesPerSec: number | null }): Promise<void> {
    this.limits = { downloadBytesPerSec: limits.downloadBytesPerSec ?? -1, uploadBytesPerSec: limits.uploadBytesPerSec ?? -1 };
    this.client?.throttleDownload(this.limits.downloadBytesPerSec);
    this.client?.throttleUpload(this.limits.uploadBytesPerSec);
  }

  /** Saves every download's progress, then stops everything. Downloads carry on after restore(). */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.saver) clearInterval(this.saver);
    await Promise.all(
      [...this.entries.values()].map(async (entry) => {
        if (entry.download) await this.save(entry);
        await this.stop(entry, !entry.download && entry.deleteOnRelease);
      }),
    );
    this.entries.clear();
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
    this.serverUrl = null;
    const client = this.client ?? (this.loading ? await this.loading.catch(() => null) : null);
    this.client = null;
    if (client && !client.destroyed) await new Promise<void>((resolve) => client.destroy(() => resolve()));
  }
}

/** The peer addresses a magnet link names (x.pe=host:port). */
function magnetPeers(magnet: string): string[] {
  return [...magnet.matchAll(/[?&]x\.pe=([^&]+)/g)].map((m) => decodeURIComponent(m[1]!));
}

function selectAll(torrent: Torrent) {
  for (const f of torrent.files) f.select();
}

/** Resolves once the torrent has its file list; a stream gives up after timeoutMs. */
function whenReady(torrent: Torrent, timeoutMs: number): Promise<void> {
  if (torrent.ready) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer);
      torrent.off("ready", onReady);
      torrent.off("error", onError);
      if (err) reject(err);
      else resolve();
    };
    const onReady = () => done();
    const onError = (err: Error) => done(new TorrentEngineError("INVALID_TORRENT", err.message));
    const timer = setTimeout(
      () => done(new TorrentEngineError("NO_METADATA", "Couldn't find anyone sharing this torrent. It may have no seeders right now.")),
      timeoutMs,
    );
    torrent.once("ready", onReady);
    torrent.once("error", onError);
  });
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
