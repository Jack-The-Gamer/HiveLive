import type { DownloadStatus } from "@hivelive/shared";

export interface TorrentClientConfig {
  baseUrl: string;
  username?: string | null;
  password?: string | null;
}

export interface TorrentInfo {
  hash: string;
  name: string;
  /** 0..1 */
  progress: number;
  /** Bytes per second. */
  downloadSpeed: number;
  /** Seconds remaining, or null when unknown/infinite. */
  eta: number | null;
  /** HiveLive status derived from the client's own state. */
  status: DownloadStatus;
  /** The client's raw state string, for debugging. */
  rawState: string;
  sizeBytes: number;
  /** Absolute path of the downloaded file or folder, as the client sees it. */
  contentPath: string | null;
  tags: string[];
  /** Bytes uploaded, when the client reports it. */
  uploadedBytes?: number;
}

export interface AddTorrentOptions {
  /** Magnet URI or .torrent URL. */
  source: string;
  tags: string[];
  savePath?: string | null;
}

/** Download-client adapter interface (blueprint §5.2 TorrentService): qBittorrent and Transmission. */
export interface TorrentClient {
  /** Resolves with the client version if reachable and the login works. */
  test(): Promise<{ version: string }>;
  add(options: AddTorrentOptions): Promise<void>;
  list(filter: { hashes?: string[]; tag?: string }): Promise<TorrentInfo[]>;
  pause(hashes: string[]): Promise<void>;
  resume(hashes: string[]): Promise<void>;
  remove(hashes: string[], deleteFiles: boolean): Promise<void>;
}

/** An error whose message is safe and useful to show the user. */
export class TorrentClientError extends Error {}
