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

export const DOWNLOAD_CLIENT_TYPES = ["builtin", "qbittorrent", "transmission"] as const;
export type DownloadClientType = (typeof DOWNLOAD_CLIENT_TYPES)[number];
export const DOWNLOAD_CLIENT_LABELS: Record<DownloadClientType, string> = {
  builtin: "Built in",
  qbittorrent: "qBittorrent",
  transmission: "Transmission",
};

/** Blank or 0 means "not set". */
const optionalNumber = (max: number, whole = false) =>
  z.preprocess(
    (v) => (v === "" || v === null || v === undefined || v === 0 || v === "0" ? undefined : v),
    (whole
      ? z.coerce.number({ error: "Enter a number" }).int("Whole numbers only")
      : z.coerce.number({ error: "Enter a number" })
    )
      .positive("Enter a number above 0")
      .max(max)
      .optional(),
  );

/** KiB/s; blank or 0 = unlimited. */
const speedLimit = z.preprocess(
  (v) => (v === "" || v === null ? undefined : v),
  z.coerce.number({ error: "Enter a number" }).int("Whole numbers only").min(0, "Can't be negative").max(10_000_000).optional(),
);

export const downloadClientInputSchema = z
  .object({
    type: z.enum(DOWNLOAD_CLIENT_TYPES).default("qbittorrent"),
    /** External clients only. */
    baseUrl: z
      .url({ protocol: /^https?$/, error: "Enter a full http:// or https:// URL" })
      .transform((u) => u.replace(/\/+$/, ""))
      .optional(),
    /** Optional: qBittorrent can skip auth for localhost/whitelisted subnets; Transmission often has none. */
    username: z.string().trim().max(200).optional(),
    /** Omit on update to keep the stored password. Empty string clears it. */
    password: z.string().max(500).optional(),
    /**
     * Where downloads are saved. External clients: a folder as the client sees it (empty = its own default).
     * Built in: a folder on this machine (empty = HiveLive's downloads folder).
     */
    savePath: z.string().trim().max(500).optional(),
    /**
     * Path mapping, for when qBittorrent and HiveLive see the same folder under different paths
     * (e.g. qBittorrent in Docker reports /downloads, HiveLive sees D:\Torrents). Both or neither.
     */
    remotePath: z.string().trim().max(500).optional(),
    localPath: z.string().trim().max(500).optional(),
    /** Built in only. */
    downloadLimitKib: speedLimit,
    uploadLimitKib: speedLimit,
    /** Stop seeding after uploading this multiple of the torrent's size. Blank = no ratio. */
    seedRatio: optionalNumber(100),
    /** Stop seeding this many hours after it finishes. Blank = no time limit. */
    seedHours: optionalNumber(24 * 365, true),
    /** How many torrents download at once. Blank = no cap. */
    maxActive: optionalNumber(100, true),
    /** Ask the router to forward the incoming peer port. */
    mapPort: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type !== "builtin" && !v.baseUrl) ctx.addIssue({ code: "custom", path: ["baseUrl"], message: "Enter the client's address" });
    // The built-in client saves on this machine, so the folder must be a full path here (C:\..., /..., \\server\...).
    if (v.type === "builtin" && v.savePath && !/^([a-zA-Z]:[\\/]|\/|\\\\)/.test(v.savePath)) {
      ctx.addIssue({ code: "custom", path: ["savePath"], message: "Enter a full folder path" });
    }
  });
export type DownloadClientInput = z.input<typeof downloadClientInputSchema>;

export interface DownloadClientView {
  type: DownloadClientType;
  /** Empty for the built-in client. */
  baseUrl: string;
  username: string | null;
  hasPassword: boolean;
  savePath: string | null;
  remotePath: string | null;
  localPath: string | null;
  downloadLimitKib: number | null;
  uploadLimitKib: number | null;
  /** Null: seed for as long as the torrent is left running. */
  seedRatio: number | null;
  seedHours: number | null;
  maxActive: number | null;
  mapPort: boolean;
}

export interface DownloadClientSettingsView {
  /** The saved client; null = none saved, so the built-in one is used if available. */
  client: DownloadClientView | null;
  builtin: {
    /** False when the API and worker run as separate processes (--role): the built-in client needs both. */
    available: boolean;
    /** Where it saves when no folder is set. */
    defaultSavePath: string;
  };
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
