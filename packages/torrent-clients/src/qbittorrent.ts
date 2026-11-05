import type { DownloadStatus } from "@hivelive/shared";
import {
  TorrentClientError,
  type AddTorrentOptions,
  type TorrentClient,
  type TorrentClientConfig,
  type TorrentInfo,
} from "./types.js";

/** qBittorrent reports this ETA for "never". */
const INFINITE_ETA = 8_640_000;
const TIMEOUT_MS = 10_000;

/** Maps qBittorrent's torrent state to HiveLive's status. Covers both 4.x ("paused*") and 5.x ("stopped*") names. */
export function qbStateToStatus(state: string, progress: number): DownloadStatus {
  switch (state) {
    case "error":
    case "missingFiles":
      return "FAILED";
    case "pausedDL":
    case "stoppedDL":
      return "PAUSED";
    case "queuedDL":
      return "QUEUED";
    case "uploading":
    case "stalledUP":
    case "forcedUP":
    case "queuedUP":
    case "checkingUP":
    case "pausedUP":
    case "stoppedUP":
      return "SEEDING";
    default:
      // downloading, stalledDL, metaDL, forcedDL, checkingDL, allocating, moving, checkingResumeData, unknown
      return progress >= 1 ? "SEEDING" : "DOWNLOADING";
  }
}

interface QbTorrent {
  hash: string;
  name: string;
  progress: number;
  dlspeed: number;
  eta: number;
  state: string;
  size: number;
  total_size?: number;
  content_path?: string;
  tags?: string;
}

export class QBittorrentClient implements TorrentClient {
  private sid: string | null = null;
  private apiVersion: number[] | null = null;

  constructor(private readonly config: TorrentClientConfig) {}

  private url(path: string): string {
    return `${this.config.baseUrl}/api/v2/${path}`;
  }

  private async raw(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    // qBittorrent's CSRF check compares Referer/Origin with its own host.
    headers.set("Referer", this.config.baseUrl);
    if (this.sid) headers.set("Cookie", `SID=${this.sid}`);
    try {
      return await fetch(this.url(path), { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new TorrentClientError("Timed out waiting for qBittorrent");
      }
      const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err);
      throw new TorrentClientError(`Couldn't connect to qBittorrent (${cause})`);
    }
  }

  private async login(): Promise<void> {
    this.sid = null;
    if (!this.config.username) return; // relies on qBittorrent's "bypass authentication" setting
    const res = await this.raw("auth/login", {
      method: "POST",
      body: new URLSearchParams({ username: this.config.username, password: this.config.password ?? "" }),
    });
    const text = await res.text();
    if (res.status === 403) throw new TorrentClientError("qBittorrent has temporarily banned this IP after failed logins");
    if (!res.ok || text.trim() !== "Ok.") throw new TorrentClientError("qBittorrent rejected the username or password");
    const sid = res.headers.get("set-cookie")?.match(/SID=([^;]+)/)?.[1];
    if (!sid) throw new TorrentClientError("qBittorrent accepted the login but sent no session cookie");
    this.sid = sid;
  }

  /** Calls the API, logging in first or again when the session is missing/expired. */
  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    if (!this.sid && this.config.username) await this.login();
    let res = await this.raw(path, init);
    if (res.status === 403) {
      await this.login();
      res = await this.raw(path, init);
      if (res.status === 403) {
        throw new TorrentClientError(
          this.config.username
            ? "qBittorrent refused access with these credentials"
            : "qBittorrent requires a username and password",
        );
      }
    }
    if (res.status === 404) throw new TorrentClientError(`qBittorrent doesn't support ${path} (is this qBittorrent?)`);
    if (!res.ok) throw new TorrentClientError(`qBittorrent responded with HTTP ${res.status}`);
    return res;
  }

  private async post(path: string, body: Record<string, string> | FormData): Promise<string> {
    const res = await this.call(path, {
      method: "POST",
      body: body instanceof FormData ? body : new URLSearchParams(body),
    });
    return res.text();
  }

  /** qBittorrent 5 (Web API 2.11+) renamed pause/resume to stop/start. */
  private async usesStopStart(): Promise<boolean> {
    if (!this.apiVersion) {
      const text = await (await this.call("app/webapiVersion")).text();
      this.apiVersion = text.trim().split(".").map(Number);
    }
    const [major = 0, minor = 0] = this.apiVersion;
    return major > 2 || (major === 2 && minor >= 11);
  }

  async test(): Promise<{ version: string }> {
    const res = await this.call("app/version");
    const version = (await res.text()).trim();
    if (!/^v?\d/.test(version)) throw new TorrentClientError("That URL answered, but it isn't qBittorrent");
    return { version };
  }

  async add({ source, tags, savePath }: AddTorrentOptions): Promise<void> {
    const form = new FormData();
    form.set("urls", source);
    form.set("tags", tags.join(","));
    if (savePath) form.set("savepath", savePath);
    const text = await this.post("torrents/add", form);
    if (text.trim() === "Fails.") throw new TorrentClientError("qBittorrent couldn't add this torrent");
  }

  async list(filter: { hashes?: string[]; tag?: string }): Promise<TorrentInfo[]> {
    const params = new URLSearchParams();
    if (filter.hashes) {
      if (filter.hashes.length === 0) return [];
      params.set("hashes", filter.hashes.join("|"));
    }
    if (filter.tag) params.set("tag", filter.tag);
    const res = await this.call(`torrents/info?${params}`);
    const torrents = (await res.json()) as QbTorrent[];
    return torrents.map((t) => ({
      hash: t.hash.toLowerCase(),
      name: t.name,
      progress: t.progress,
      downloadSpeed: t.dlspeed,
      eta: t.eta >= INFINITE_ETA || t.eta < 0 ? null : t.eta,
      status: qbStateToStatus(t.state, t.progress),
      rawState: t.state,
      sizeBytes: t.total_size ?? t.size,
      contentPath: t.content_path || null,
      tags: (t.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    }));
  }

  async pause(hashes: string[]): Promise<void> {
    await this.post((await this.usesStopStart()) ? "torrents/stop" : "torrents/pause", { hashes: hashes.join("|") });
  }

  async resume(hashes: string[]): Promise<void> {
    await this.post((await this.usesStopStart()) ? "torrents/start" : "torrents/resume", { hashes: hashes.join("|") });
  }

  async remove(hashes: string[], deleteFiles: boolean): Promise<void> {
    await this.post("torrents/delete", { hashes: hashes.join("|"), deleteFiles: String(deleteFiles) });
  }
}
