import { z } from "zod";
import type { NextEpisodePlay, PlaybackInfo } from "./library.js";
import type { PlaybackDecision, PlaybackSupport } from "./playback.js";

/**
 * Preview streaming: watching a search result straight from the swarm while it downloads (blueprint §8.1).
 *
 *   connecting  fetching the torrent's metadata from peers
 *   buffering   reading the start of the video to find out what's in it
 *   ready       playable
 *   failed      see `error`
 */
export const PREVIEW_STATES = ["connecting", "buffering", "ready", "failed"] as const;
export type PreviewState = (typeof PREVIEW_STATES)[number];

export interface PreviewFileView {
  /** Index in the torrent's file list. */
  index: number;
  /** Path inside the torrent, e.g. "Show S01/Show.S01E02.mkv". */
  name: string;
  sizeBytes: number;
}

/** How the download of the file being watched is going. */
export interface PreviewStats {
  sizeBytes: number;
  downloadedBytes: number;
  /** 0–1 */
  progress: number;
  /** Bytes per second. */
  downloadSpeed: number;
  uploadSpeed: number;
  peers: number;
  /** Downloaded parts of the file, as [start, end] fractions (0–1) of its size, for the seek bar. */
  ranges: Array<[number, number]>;
  done: boolean;
}

export interface PreviewView {
  id: string;
  title: string;
  state: PreviewState;
  error: string | null;
  /** Video files in the torrent, largest first. */
  files: PreviewFileView[];
  fileIndex: number | null;
  stats: PreviewStats | null;
  /** Once ready: what's in the file and how this browser should play it. */
  playback: {
    media: PlaybackInfo["media"];
    /** File extension, e.g. "mkv". */
    container: string;
    decision: PlaybackDecision | null;
    support: PlaybackSupport;
  } | null;
  /** Byte-range URL of the file for direct play. */
  directUrl: string | null;
  /** Set once "Add to library" handed the torrent to the download client. */
  downloadId: string | null;
  /** The next episode, when this torrent is one episode of a show. Options are best first. */
  next: NextEpisodePlay | null;
}

export interface PreviewSupport {
  /** An admin turned preview streaming on (Settings → Streaming). */
  enabled: boolean;
}

/** A cached search result, or a torrent auto-play chose without a search. */
export const startPreviewSchema = z.union([
  z.object({ resultId: z.string().min(1).max(200) }),
  z.object({
    title: z.string().min(1).max(500),
    infoHash: z.string().regex(/^[a-fA-F0-9]{40}$/),
    sizeBytes: z.number().int().nonnegative(),
  }),
]);
export const previewFileSchema = z.object({ fileIndex: z.number().int().min(0) });
export const swarmCheckSchema = z.object({ infoHash: z.string().regex(/^[a-fA-F0-9]{40}$/) });

export interface PreviewSettingsView {
  enabled: boolean;
}
export const previewSettingsSchema = z.object({ enabled: z.boolean() });
