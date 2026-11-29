import type { DownloadStatus } from "@hivelive/shared";
import { TorrentEngineError, type DownloadInfo, type EngineApi } from "./engine/engine.js";
import { TorrentClientError, type AddTorrentOptions, type TorrentClient, type TorrentInfo } from "./types.js";

/** .torrent files are small; anything bigger isn't one. */
const MAX_TORRENT_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 5;

const STATUS: Record<DownloadInfo["state"], DownloadStatus> = {
  metadata: "QUEUED",
  downloading: "DOWNLOADING",
  seeding: "SEEDING",
  paused: "PAUSED",
  error: "FAILED",
};

export interface BuiltinClientOptions {
  /** For tests: how .torrent URLs are fetched. */
  fetch?: typeof fetch;
}

/**
 * HiveLive's own download client: the shared TorrentEngine behind the same interface as qBittorrent and
 * Transmission. Files are saved where AddTorrentOptions.savePath says (a folder on this machine), so no path
 * mapping is ever needed.
 */
export class BuiltinClient implements TorrentClient {
  constructor(
    readonly engine: EngineApi,
    private readonly options: BuiltinClientOptions = {},
  ) {}

  async test(): Promise<{ version: string }> {
    return { version: "built in" };
  }

  async add({ source, tags, savePath }: AddTorrentOptions): Promise<void> {
    if (!savePath) throw new TorrentClientError("The built-in download client needs a folder to save to.");
    const input = source.startsWith("magnet:") ? source : await this.fetchTorrent(source);
    try {
      await this.engine.addDownload({ source: input, path: savePath, tags });
    } catch (err) {
      if (err instanceof TorrentEngineError) throw new TorrentClientError(err.message);
      throw err;
    }
  }

  /**
   * Fetches a .torrent URL from an indexer. Indexer managers often answer with a redirect to a magnet link
   * instead, which is followed here (fetch can't follow it).
   */
  private async fetchTorrent(url: string): Promise<string | Uint8Array> {
    const get = this.options.fetch ?? fetch;
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let res: Response;
      try {
        res = await get(current, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
      } catch (err) {
        throw new TorrentClientError(`Couldn't fetch the torrent file: ${(err as Error).message}`);
      }
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) throw new TorrentClientError(`The torrent link redirected nowhere (HTTP ${res.status}).`);
        if (location.startsWith("magnet:")) return location;
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) throw new TorrentClientError(`The indexer didn't give the torrent file (HTTP ${res.status}).`);
      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > MAX_TORRENT_BYTES) throw new TorrentClientError("That link isn't a torrent file (it's too big).");
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > MAX_TORRENT_BYTES) throw new TorrentClientError("That link isn't a torrent file (it's too big).");
      return bytes;
    }
    throw new TorrentClientError("The torrent link redirected too many times.");
  }

  async list(filter: { hashes?: string[]; tag?: string }): Promise<TorrentInfo[]> {
    const hashes = filter.hashes ? new Set(filter.hashes.map((h) => h.toLowerCase())) : null;
    return (await this.engine.downloads())
      .filter((d) => (!hashes || hashes.has(d.infoHash)) && (!filter.tag || d.tags.includes(filter.tag)))
      .map((d) => ({
        hash: d.infoHash,
        name: d.name,
        progress: d.progress,
        downloadSpeed: d.downloadSpeed,
        eta: d.eta,
        status: STATUS[d.state],
        rawState: d.error ? `error: ${d.error}` : d.suspended ? "paused: the network connection is down" : d.state,
        sizeBytes: d.sizeBytes,
        contentPath: d.contentPath,
        tags: d.tags,
        uploadedBytes: d.uploadedBytes,
      }));
  }

  private async each(hashes: string[], fn: (hash: string) => Promise<void>): Promise<void> {
    for (const hash of hashes) {
      try {
        await fn(hash);
      } catch (err) {
        // Like the other clients: an unknown hash is ignored.
        if (!(err instanceof TorrentEngineError && err.code === "NOT_FOUND")) throw err;
      }
    }
  }

  pause(hashes: string[]): Promise<void> {
    return this.each(hashes, (h) => this.engine.pause(h));
  }

  resume(hashes: string[]): Promise<void> {
    return this.each(hashes, (h) => this.engine.resume(h));
  }

  remove(hashes: string[], deleteFiles: boolean): Promise<void> {
    return this.each(hashes, (h) => this.engine.remove(h, deleteFiles));
  }

  /** Speed limits in KiB/s (null or 0 = unlimited). */
  configure(limits: { downloadLimitKib: number | null; uploadLimitKib: number | null }): void {
    const bytes = (kib: number | null) => (kib && kib > 0 ? kib * 1024 : null);
    // EngineProcess keeps the limits and gives them to a restarted engine, so a failure here loses nothing.
    void this.engine
      .setLimits({ downloadBytesPerSec: bytes(limits.downloadLimitKib), uploadBytesPerSec: bytes(limits.uploadLimitKib) })
      .catch(() => {});
  }
}
