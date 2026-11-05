import type { DownloadStatus } from "@hivelive/shared";
import {
  TorrentClientError,
  type AddTorrentOptions,
  type TorrentClient,
  type TorrentClientConfig,
  type TorrentInfo,
} from "./types.js";

const TIMEOUT_MS = 10_000;
const SESSION_HEADER = "X-Transmission-Session-Id";
/** RPC 17 (Transmission 4.0) takes labels in torrent-add; 16 (3.0) only in torrent-set; older has none. */
const LABELS_ON_ADD_RPC = 17;
const LABELS_RPC = 16;

const FIELDS = [
  "hashString",
  "name",
  "percentDone",
  "rateDownload",
  "eta",
  "status",
  "error",
  "errorString",
  "totalSize",
  "sizeWhenDone",
  "downloadDir",
  "labels",
] as const;

interface TrTorrent {
  hashString: string;
  name: string;
  percentDone: number;
  rateDownload: number;
  /** -1 unknown, -2 infinite. */
  eta: number;
  /** 0 stopped, 1 check queued, 2 checking, 3 download queued, 4 downloading, 5 seed queued, 6 seeding. */
  status: number;
  /** 0 ok, 1 tracker warning, 2 tracker error, 3 local error (e.g. disk). */
  error: number;
  errorString: string;
  totalSize: number;
  sizeWhenDone: number;
  downloadDir: string;
  labels?: string[];
}

const STATE_NAMES = ["stopped", "check-wait", "checking", "download-wait", "downloading", "seed-wait", "seeding"];

/** Maps Transmission's status (and local errors) to HiveLive's. Tracker warnings aren't failures. */
export function trStatusToStatus(status: number, percentDone: number, error = 0): DownloadStatus {
  if (error === 3) return "FAILED";
  switch (status) {
    case 0:
      return percentDone >= 1 ? "SEEDING" : "PAUSED";
    case 3:
      return "QUEUED";
    case 5:
    case 6:
      return "SEEDING";
    default:
      // 1, 2 (checking) and 4 (downloading)
      return percentDone >= 1 ? "SEEDING" : "DOWNLOADING";
  }
}

/** Joins with the separator the client's own paths use (Transmission can run on Windows). */
function joinRemote(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/**
 * Transmission's RPC (blueprint Phase 5: a second TorrentService, proving the interface is pluggable).
 * One JSON endpoint; a session id handed out in a 409 guards against CSRF; Basic auth when enabled.
 * HiveLive's tags become Transmission labels (Transmission 3.0+).
 */
export class TransmissionClient implements TorrentClient {
  private sessionId: string | null = null;
  private rpcVersion: number | null = null;
  private readonly rpcUrl: string;

  constructor(private readonly config: TorrentClientConfig) {
    // Accept the web UI address (http://host:9091) or the RPC address itself.
    const base = config.baseUrl.replace(/\/+$/, "");
    this.rpcUrl = /\/rpc$/.test(base) ? base : `${base.replace(/\/transmission(\/web)?$/, "")}/transmission/rpc`;
  }

  private async post(body: string): Promise<Response> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.sessionId) headers[SESSION_HEADER] = this.sessionId;
    if (this.config.username) {
      headers.Authorization = `Basic ${Buffer.from(`${this.config.username}:${this.config.password ?? ""}`).toString("base64")}`;
    }
    try {
      return await fetch(this.rpcUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new TorrentClientError("Timed out waiting for Transmission");
      }
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err);
      throw new TorrentClientError(`Couldn't connect to Transmission (${cause})`);
    }
  }

  private async rpc<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    const body = JSON.stringify({ method, arguments: args });
    let res = await this.post(body);
    if (res.status === 409) {
      // First call, or the session id rotated: take the new one and retry once.
      this.sessionId = res.headers.get(SESSION_HEADER);
      if (!this.sessionId) throw new TorrentClientError("That URL answered, but it isn't Transmission");
      res = await this.post(body);
    }
    if (res.status === 401) {
      throw new TorrentClientError(this.config.username ? "Transmission rejected the username or password" : "Transmission requires a username and password");
    }
    if (res.status === 403) throw new TorrentClientError("Transmission refused this address (check rpc-whitelist in its settings)");
    if (res.status === 404) throw new TorrentClientError("No Transmission RPC at that URL (it usually ends in :9091)");
    if (!res.ok) throw new TorrentClientError(`Transmission responded with HTTP ${res.status}`);
    let json: { result?: string; arguments?: T };
    try {
      json = (await res.json()) as { result?: string; arguments?: T };
    } catch {
      throw new TorrentClientError("That URL answered, but it isn't Transmission");
    }
    if (json.result !== "success") throw new TorrentClientError(`Transmission: ${json.result ?? "unknown error"}`);
    return json.arguments as T;
  }

  private async version(): Promise<{ version: string; rpc: number }> {
    const s = await this.rpc<{ version?: string; "rpc-version"?: number }>("session-get", { fields: ["version", "rpc-version"] });
    this.rpcVersion = s["rpc-version"] ?? 0;
    return { version: s.version ?? "unknown", rpc: this.rpcVersion };
  }

  async test(): Promise<{ version: string }> {
    const { version } = await this.version();
    return { version };
  }

  async add({ source, tags, savePath }: AddTorrentOptions): Promise<void> {
    const rpc = this.rpcVersion ?? (await this.version()).rpc;
    const args: Record<string, unknown> = { filename: source };
    if (savePath) args["download-dir"] = savePath;
    if (rpc >= LABELS_ON_ADD_RPC) args.labels = tags;
    const added = await this.rpc<{ "torrent-added"?: { hashString: string }; "torrent-duplicate"?: { hashString: string } }>("torrent-add", args);
    const hash = (added["torrent-added"] ?? added["torrent-duplicate"])?.hashString;
    if (!hash) throw new TorrentClientError("Transmission couldn't add this torrent");
    if (rpc >= LABELS_RPC && rpc < LABELS_ON_ADD_RPC && tags.length) await this.rpc("torrent-set", { ids: [hash], labels: tags });
  }

  async list(filter: { hashes?: string[]; tag?: string }): Promise<TorrentInfo[]> {
    if (filter.hashes && filter.hashes.length === 0) return [];
    const args: Record<string, unknown> = { fields: FIELDS };
    if (filter.hashes) args.ids = filter.hashes;
    const { torrents = [] } = await this.rpc<{ torrents?: TrTorrent[] }>("torrent-get", args);
    return torrents
      .filter((t) => !filter.tag || (t.labels ?? []).includes(filter.tag))
      .map((t) => ({
        hash: t.hashString.toLowerCase(),
        name: t.name,
        progress: t.percentDone,
        downloadSpeed: t.rateDownload,
        eta: t.eta >= 0 ? t.eta : null,
        status: trStatusToStatus(t.status, t.percentDone, t.error),
        rawState: t.error === 3 ? `error: ${t.errorString}` : (STATE_NAMES[t.status] ?? String(t.status)),
        sizeBytes: t.sizeWhenDone || t.totalSize,
        contentPath: t.downloadDir ? joinRemote(t.downloadDir, t.name) : null,
        tags: t.labels ?? [],
      }));
  }

  async pause(hashes: string[]): Promise<void> {
    await this.rpc("torrent-stop", { ids: hashes });
  }

  async resume(hashes: string[]): Promise<void> {
    await this.rpc("torrent-start", { ids: hashes });
  }

  async remove(hashes: string[], deleteFiles: boolean): Promise<void> {
    await this.rpc("torrent-remove", { ids: hashes, "delete-local-data": deleteFiles });
  }
}
