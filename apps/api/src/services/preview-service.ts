import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import type { FastifyBaseLogger } from "fastify";
import { rememberBadPlay, type Prisma, type PrismaClient } from "@hivelive/db";
import { ffmpegStatus, probeFile } from "@hivelive/media";
import { TorrentEngineError, type EngineApi, type RangeResponse } from "@hivelive/torrent-clients/engine";
import {
  API_PREFIX,
  P2P_INDEX_NAME,
  claimedReleaseMismatch,
  decidePlayback,
  magnetFor,
  parseQuality,
  parseRelease,
  playabilityOf,
  type BrowserCaps,
  type NextEpisodePlay,
  type MediaProbe,
  type PlaybackDecision,
  type PreviewFileView,
  type PreviewSettingsView,
  type PreviewState,
  type PreviewSupport,
  type PreviewView,
  type StreamSessionView,
} from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import type { DownloadService } from "./download-service.js";
import type { IndexerService, StoredResult } from "./indexer-service.js";
import { nextAfterRelease } from "./next-release.js";
import type { PlaybackService } from "./playback-service.js";
import type { TranscodeManager } from "./transcode-manager.js";

const SETTING_KEY = "preview";
/** A preview nobody has looked at for this long (no status polls, no reads) is stopped and deleted. */
const IDLE_MS = 5 * 60_000;
/** Probing reads the file's header (and, for some MP4s, its end) from the swarm. */
const PROBE_ATTEMPTS = 3;
/** A torrent still downloading can be slow to give FFmpeg its next few seconds. */
const STREAM_WAIT_MS = 120_000;
const MAX_TORRENT_FILE_BYTES = 10 * 1024 * 1024;

interface Session {
  id: string;
  userId: string;
  result: StoredResult;
  state: PreviewState;
  error: string | null;
  infoHash: string | null;
  files: PreviewFileView[];
  fileIndex: number | null;
  /** Probe per file index; null = couldn't be probed (FFmpeg missing or unreadable). */
  probes: Map<number, MediaProbe | null>;
  lastAccess: number;
  downloadId: string | null;
  closed: boolean;
  /** Computed once. Undefined until the first view. */
  nextChoice?: NextEpisodePlay | null;
}

export interface PreviewServiceDeps {
  prisma: PrismaClient;
  engine: EngineApi;
  /** False when the engine is shared with the built-in download client (whoever made it closes it). */
  ownsEngine: boolean;
  indexers: IndexerService;
  downloads: DownloadService;
  playback: PlaybackService;
  transcodes: TranscodeManager;
  maxSessions: number;
  log: FastifyBaseLogger;
  /** Test hook. */
  fetch?: typeof fetch;
}

const transcodeKey = (id: string) => `preview:${id}`;
const containerOf = (name: string) => extname(name).slice(1).toLowerCase();

/** A torrent auto-play chose. It was never a search result, so it isn't in the search cache. */
function directResult(input: { title: string; infoHash: string; sizeBytes: number }): StoredResult {
  const infoHash = input.infoHash.toLowerCase();
  return {
    id: `next:${infoHash}`,
    indexerId: "p2p",
    guid: infoHash,
    title: input.title,
    sizeBytes: input.sizeBytes,
    seeders: 0,
    leechers: 0,
    indexerName: P2P_INDEX_NAME,
    publishedAt: null,
    quality: null,
    infoHash,
    magnetUri: magnetFor(infoHash, input.title),
    downloadUrl: null,
  };
}

/**
 * Preview streaming (blueprint §8.1): watch a search result from the swarm while it downloads, then optionally
 * "Add to library", which hands it to the download client. Off until an admin turns it on, because the
 * server connects to peers itself (not through qBittorrent, or any VPN qBittorrent uses).
 */
export class PreviewService {
  private readonly sessions = new Map<string, Session>();
  private readonly reaper: NodeJS.Timeout;

  constructor(private readonly deps: PreviewServiceDeps) {
    this.reaper = setInterval(() => void this.reap(), 15_000);
    this.reaper.unref();
  }

  // ---- settings ----

  async settings(): Promise<PreviewSettingsView> {
    const row = await this.deps.prisma.appSetting.findUnique({ where: { key: SETTING_KEY } });
    const value = (row?.value ?? {}) as { enabled?: boolean };
    return { enabled: value.enabled === true };
  }

  async saveSettings(input: PreviewSettingsView): Promise<PreviewSettingsView> {
    const value = { enabled: input.enabled } as Prisma.InputJsonValue;
    await this.deps.prisma.appSetting.upsert({ where: { key: SETTING_KEY }, create: { key: SETTING_KEY, value }, update: { value } });
    if (!input.enabled) await this.closeAll();
    return this.settings();
  }

  async support(): Promise<PreviewSupport> {
    return { enabled: (await this.settings()).enabled };
  }

  // ---- sessions ----

  async start(userId: string, input: { resultId: string } | { title: string; infoHash: string; sizeBytes: number }): Promise<PreviewView> {
    if (!(await this.settings()).enabled) {
      throw new HttpError(403, "PREVIEW_DISABLED", "Streaming while downloading is turned off. An admin can turn it on in Settings → Streaming.");
    }
    const result = "resultId" in input ? await this.deps.indexers.getStoredResult(input.resultId) : directResult(input);
    if (!result) throw new HttpError(410, "RESULT_EXPIRED", "This search result has expired. Search again.");
    if (!result.magnetUri && !result.downloadUrl) throw new HttpError(422, "NO_SOURCE", "This result has no magnet or torrent link");

    // One preview per user: starting another replaces it.
    for (const s of [...this.sessions.values()]) if (s.userId === userId) await this.end(s);
    if (this.sessions.size >= this.deps.maxSessions) {
      const idlest = [...this.sessions.values()].sort((a, b) => a.lastAccess - b.lastAccess)[0]!;
      if (Date.now() - idlest.lastAccess < 30_000) {
        throw new HttpError(503, "TOO_MANY_PREVIEWS", "The server is already streaming as many torrents as it can. Try again shortly.");
      }
      await this.end(idlest);
    }

    const session: Session = {
      id: randomBytes(9).toString("base64url"),
      userId,
      result,
      state: "connecting",
      error: null,
      infoHash: null,
      files: [],
      fileIndex: null,
      probes: new Map(),
      lastAccess: Date.now(),
      downloadId: null,
      closed: false,
    };
    this.sessions.set(session.id, session);
    void this.connect(session);
    return this.toView(session, null);
  }

  private fail(s: Session, message: string) {
    s.state = "failed";
    s.error = message;
  }

  /** Metadata, file list, then the first (largest) video. Runs in the background; the player polls. */
  private async connect(s: Session): Promise<void> {
    try {
      const source = await this.resolveSource(s.result);
      const infoHash = await this.deps.engine.open(source);
      if (s.closed) {
        await this.deps.engine.release(infoHash);
        return;
      }
      s.infoHash = infoHash;
      s.files = await this.deps.engine.videoFiles(infoHash);
      if (s.files.length === 0) return this.fail(s, "This torrent has no video files.");
      await this.choose(s, s.files[0]!.index);
    } catch (err) {
      if (s.closed) return;
      this.deps.log.warn(`Preview ${s.id} (${s.result.title}) failed: ${(err as Error).message}`);
      this.fail(s, err instanceof TorrentEngineError || err instanceof HttpError ? err.message : "Couldn't start streaming this torrent.");
    }
  }

  /** A magnet as-is; a .torrent link fetched (indexers often redirect those to a magnet). */
  private async resolveSource(result: StoredResult): Promise<string | Uint8Array> {
    if (result.magnetUri) return result.magnetUri;
    let url = result.downloadUrl!;
    const doFetch = this.deps.fetch ?? fetch;
    for (let hop = 0; hop < 5; hop++) {
      if (url.startsWith("magnet:")) return url;
      if (!/^https?:\/\//i.test(url)) break;
      const res = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        url = new URL(location, url).toString();
        continue;
      }
      if (!res.ok) throw new HttpError(502, "TORRENT_FETCH_FAILED", `The indexer returned ${res.status} for the torrent file.`);
      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > MAX_TORRENT_FILE_BYTES) break;
      const body = new Uint8Array(await res.arrayBuffer());
      if (body.byteLength > MAX_TORRENT_FILE_BYTES) break;
      return body;
    }
    throw new HttpError(502, "TORRENT_FETCH_FAILED", "Couldn't get the torrent file from the indexer.");
  }

  /** Switches to a file: downloads it in order and works out what's inside. */
  private async choose(s: Session, fileIndex: number): Promise<void> {
    const engine = this.deps.engine;
    const infoHash = s.infoHash!;
    s.fileIndex = fileIndex;
    s.error = null;
    await engine.select(infoHash, fileIndex);
    await this.deps.transcodes.destroyFor(transcodeKey(s.id));
    if (s.probes.has(fileIndex)) {
      s.state = "ready";
      return;
    }
    s.state = "buffering";

    const name = s.files.find((f) => f.index === fileIndex)!.name;
    let probe: MediaProbe | null = null;
    if ((await ffmpegStatus()).available) {
      const url = await engine.localUrl(infoHash, fileIndex);
      for (let attempt = 1; attempt <= PROBE_ATTEMPTS && !probe && !s.closed; attempt++) {
        probe = await probeFile(url).catch(() => null);
      }
    }
    if (s.closed || s.fileIndex !== fileIndex) return;
    if (!probe && playabilityOf(containerOf(name)) === "no") {
      return this.fail(s, (await this.deps.playback.support()).conversionUnavailableReason ?? "Couldn't read this video from the torrent.");
    }
    s.probes.set(fileIndex, probe);
    s.state = "ready";
    if (probe && s.infoHash) await this.noteIfMismatch(s, probe).catch(() => {});
  }

  /** A file that isn't what the listing claimed is remembered here, and sorts last next time. */
  private async noteIfMismatch(s: Session, probe: MediaProbe): Promise<void> {
    const infoHash = s.infoHash;
    if (!infoHash) return;
    const quality = s.result.quality ?? parseQuality(s.result.title) ?? parseQuality(s.files.find((f) => f.index === s.fileIndex)?.name ?? "");
    const parsed = parseRelease(s.result.title);
    const item = await this.deps.prisma.libraryItem.findFirst({
      where: { title: { equals: parsed.title, mode: "insensitive" } },
      select: { runtimeMins: true },
    });
    const mismatch = claimedReleaseMismatch(
      { quality, runtimeSecs: item?.runtimeMins ? item.runtimeMins * 60 : null },
      { height: probe.video?.height ?? null, durationSecs: probe.durationSecs },
    );
    if (mismatch) await rememberBadPlay(this.deps.prisma, infoHash);
  }

  /** Whether the DHT has anyone for this torrent. Addresses from the lookup are not kept. */
  async swarmPresent(infoHash: string): Promise<{ present: boolean }> {
    try {
      return { present: await this.deps.engine.swarmPresent(infoHash.toLowerCase()) };
    } catch (err) {
      if (err instanceof TorrentEngineError && err.code === "SUSPENDED") throw new HttpError(409, "SUSPENDED", err.message);
      throw err;
    }
  }

  private get(id: string, userId: string): Session {
    const s = this.sessions.get(id);
    if (!s || s.userId !== userId) throw new HttpError(404, "NO_SUCH_PREVIEW", "That stream has ended. Start it again from Search.");
    s.lastAccess = Date.now();
    return s;
  }

  private ready(s: Session): { infoHash: string; fileIndex: number; probe: MediaProbe | null; name: string } {
    if (s.state !== "ready" || s.infoHash === null || s.fileIndex === null) {
      throw new HttpError(409, "PREVIEW_NOT_READY", "The stream isn't ready yet.");
    }
    const fileIndex = s.fileIndex;
    return { infoHash: s.infoHash, fileIndex, probe: s.probes.get(fileIndex) ?? null, name: s.files.find((f) => f.index === fileIndex)!.name };
  }

  async view(id: string, userId: string, caps: BrowserCaps | null): Promise<PreviewView> {
    return this.toView(this.get(id, userId), caps);
  }

  async selectFile(id: string, userId: string, fileIndex: number): Promise<PreviewView> {
    const s = this.get(id, userId);
    if (!s.infoHash || s.state === "connecting") throw new HttpError(409, "PREVIEW_NOT_READY", "The stream isn't ready yet.");
    if (!s.files.some((f) => f.index === fileIndex)) throw new HttpError(404, "NO_SUCH_FILE", "No such video in this torrent");
    if (fileIndex !== s.fileIndex) void this.choose(s, fileIndex).catch((err) => this.fail(s, (err as Error).message));
    return this.toView(s, null);
  }

  private decide(probe: MediaProbe | null, container: string, caps: BrowserCaps, audioIndex?: number | null): PlaybackDecision {
    if (probe) return decidePlayback(probe, caps, { container, audioIndex });
    return { mode: "direct", video: "copy", audio: "copy", audioIndex: null, reasons: ["Couldn't inspect this file; trying to play it directly"] };
  }

  private async toView(s: Session, caps: BrowserCaps | null): Promise<PreviewView> {
    let playback: PreviewView["playback"] = null;
    if (s.state === "ready" && s.fileIndex !== null) {
      const { probe, name } = this.ready(s);
      const container = containerOf(name);
      playback = {
        media: this.deps.playback.mediaView(probe),
        container,
        decision: caps ? this.decide(probe, container, caps) : null,
        support: await this.deps.playback.support(),
      };
    }
    let stats: PreviewView["stats"] = null;
    if (s.infoHash && s.fileIndex !== null) {
      stats = await this.deps.engine.stats(s.infoHash, s.fileIndex).catch(() => null);
    }
    return {
      id: s.id,
      title: s.result.title,
      state: s.state,
      error: s.error,
      files: s.files,
      fileIndex: s.fileIndex,
      stats,
      playback,
      directUrl: s.state === "ready" ? `${API_PREFIX}/stream/preview/${s.id}/file` : null,
      downloadId: s.downloadId,
      next: await this.nextOf(s),
    };
  }

  private async nextOf(s: Session): Promise<NextEpisodePlay | null> {
    if (s.nextChoice === undefined) {
      s.nextChoice = await nextAfterRelease(this.deps.prisma, s.result.title).catch(() => null);
    }
    return s.nextChoice;
  }

  /** The file over HTTP (byte ranges) for direct play in the browser. */
  async respond(id: string, userId: string, range: string | undefined, head: boolean): Promise<RangeResponse> {
    const s = this.get(id, userId);
    const { infoHash, fileIndex } = this.ready(s);
    return this.deps.engine.respond(infoHash, fileIndex, range, head);
  }

  /** An FFmpeg (HLS) conversion of the file, reading from the torrent as it downloads. */
  async createStream(id: string, userId: string, caps: BrowserCaps, opts: { startSecs: number; audioIndex: number | null }): Promise<StreamSessionView> {
    const s = this.get(id, userId);
    const { infoHash, fileIndex, probe, name } = this.ready(s);
    const support = await this.deps.playback.support();
    if (!support.conversionAvailable) throw new HttpError(409, "CONVERSION_UNAVAILABLE", support.conversionUnavailableReason!);
    if (!probe) throw new HttpError(422, "UNREADABLE_FILE", "FFmpeg couldn't read this video");

    let decision = this.decide(probe, containerOf(name), caps, opts.audioIndex);
    if (decision.mode === "direct") decision = { ...decision, mode: "remux", reasons: ["Playing through the converter"] };
    return this.deps.transcodes.create({
      userId,
      mediaFileId: transcodeKey(s.id),
      path: await this.deps.engine.localUrl(infoHash, fileIndex),
      probe,
      decision,
      startSecs: Math.min(opts.startSecs, Math.max(0, (probe.durationSecs ?? Infinity) - 1)),
      waitMs: STREAM_WAIT_MS,
    });
  }

  /** "Add to library": the download client takes the same torrent and organizing does the rest. */
  async keep(id: string, userId: string): Promise<PreviewView> {
    const s = this.get(id, userId);
    if (!s.downloadId) {
      const download = await this.deps.downloads.addResult(userId, s.result);
      s.downloadId = download.id;
    }
    return this.toView(s, null);
  }

  async stop(id: string, userId: string): Promise<void> {
    const s = this.sessions.get(id);
    if (s && s.userId === userId) await this.end(s);
  }

  private async end(s: Session): Promise<void> {
    if (s.closed) return;
    s.closed = true;
    this.sessions.delete(s.id);
    await this.deps.transcodes.destroyFor(transcodeKey(s.id));
    if (s.infoHash) await this.deps.engine.release(s.infoHash);
  }

  private async reap(): Promise<void> {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) {
      if (now - s.lastAccess > IDLE_MS) {
        this.deps.log.info(`Preview ${s.id} idle; stopping`);
        await this.end(s);
      }
    }
  }

  count(): number {
    return this.sessions.size;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((s) => this.end(s)));
  }

  async shutdown(): Promise<void> {
    clearInterval(this.reaper);
    await this.closeAll();
    if (this.deps.ownsEngine) await this.deps.engine.close();
  }
}
