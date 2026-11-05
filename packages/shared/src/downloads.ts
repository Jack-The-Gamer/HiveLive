import type { NotificationEvent } from "./notifications.js";
import type { WatchUpdatedEvent } from "./tracking.js";
import { z } from "zod";

export const DOWNLOAD_STATUSES = [
  "QUEUED",
  "DOWNLOADING",
  "SEEDING",
  "ORGANIZING",
  "COMPLETE",
  "FAILED",
  "PAUSED",
] as const;
export type DownloadStatus = (typeof DOWNLOAD_STATUSES)[number];

/** Statuses the worker keeps syncing from the download client. */
export const ACTIVE_DOWNLOAD_STATUSES = ["QUEUED", "DOWNLOADING", "PAUSED"] as const satisfies readonly DownloadStatus[];

export interface DownloadView {
  id: string;
  title: string;
  status: DownloadStatus;
  /** 0..1 */
  progress: number;
  /** Bytes per second; null when not downloading. */
  downloadSpeed: number | null;
  /** Seconds remaining; null when unknown or not downloading. */
  eta: number | null;
  sizeBytes: number | null;
  infoHash: string | null;
  indexerName: string | null;
  errorMessage: string | null;
  /** Set once the download has been organized into the library. */
  libraryItemId: string | null;
  addedBy: string;
  createdAt: string;
  updatedAt: string;
}

export const addDownloadSchema = z.object({
  resultId: z.string().min(1),
});

export const removeDownloadQuerySchema = z.object({
  deleteFiles: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

// ---- download client settings ----

export const DOWNLOAD_CLIENT_TYPES = ["qbittorrent", "transmission"] as const;
export type DownloadClientType = (typeof DOWNLOAD_CLIENT_TYPES)[number];
export const DOWNLOAD_CLIENT_LABELS: Record<DownloadClientType, string> = { qbittorrent: "qBittorrent", transmission: "Transmission" };

export const downloadClientInputSchema = z.object({
  type: z.enum(DOWNLOAD_CLIENT_TYPES).default("qbittorrent"),
  baseUrl: z
    .url({ protocol: /^https?$/, error: "Enter a full http:// or https:// URL" })
    .transform((u) => u.replace(/\/+$/, "")),
  /** Optional: qBittorrent can skip auth for localhost/whitelisted subnets; Transmission often has none. */
  username: z.string().trim().max(200).optional(),
  /** Omit on update to keep the stored password. Empty string clears it. */
  password: z.string().max(500).optional(),
  /** Where the client saves files. Empty = the client's own default. */
  savePath: z.string().trim().max(500).optional(),
  /**
   * Path mapping, for when qBittorrent and HiveLive see the same folder under different paths
   * (e.g. qBittorrent in Docker reports /downloads, HiveLive sees D:\Torrents). Both or neither.
   */
  remotePath: z.string().trim().max(500).optional(),
  localPath: z.string().trim().max(500).optional(),
});
export type DownloadClientInput = z.input<typeof downloadClientInputSchema>;

export interface DownloadClientView {
  type: DownloadClientType;
  baseUrl: string;
  username: string | null;
  hasPassword: boolean;
  savePath: string | null;
  remotePath: string | null;
  localPath: string | null;
}

export interface DownloadClientTestResult {
  ok: true;
  version: string;
}

// ---- realtime ----

/** Pushed to every signed-in browser over Socket.IO. */
export type ServerEvent =
  | { type: "download:updated"; download: DownloadView }
  | { type: "download:removed"; id: string }
  /** A library item's metadata changed (e.g. a lookup finished). */
  | { type: "library:updated"; libraryItemId: string }
  /** Only delivered to that user's browsers. */
  | WatchUpdatedEvent
  | NotificationEvent;
