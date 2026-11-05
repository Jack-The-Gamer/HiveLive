import { z } from "zod";
import type { MediaType } from "./library.js";

/**
 * Watch tracking (blueprint §5.2 TrackingService, Phase 4): resume positions, watched state and favorites,
 * all per user.
 */

/** Past this fraction of the runtime (credits), a video counts as watched. */
export const WATCHED_FRACTION = 0.9;
/** Resuming is offered only after this many seconds in; earlier, starting over is just as good. */
export const RESUME_MIN_SECS = 30;

export const progressInputSchema = z.object({
  positionSecs: z.number().min(0).max(48 * 3600),
  durationSecs: z.number().positive().max(48 * 3600).optional(),
});
export type ProgressInput = z.infer<typeof progressInputSchema>;

export const watchedInputSchema = z.object({ watched: z.boolean() });

export interface ProgressView {
  positionSecs: number;
  durationSecs: number | null;
  watched: boolean;
  updatedAt: string;
}

/** Whether a saved position is worth resuming from. */
export function isResumable(p: Pick<ProgressView, "positionSecs" | "durationSecs" | "watched"> | null): boolean {
  if (!p || p.watched || p.positionSecs < RESUME_MIN_SECS) return false;
  return !p.durationSecs || p.positionSecs < p.durationSecs * WATCHED_FRACTION;
}

export const WATCH_STATUSES = ["unwatched", "in-progress", "watched"] as const;
export type WatchStatus = (typeof WATCH_STATUSES)[number];

/** A user's state for a title, on library cards. */
export interface ItemWatchState {
  status: WatchStatus;
  /** 0–1: how far into the movie, or the share of episodes watched. null when nothing's been watched. */
  progress: number | null;
  /** TV/anime: episodes in the library not watched yet. */
  unwatchedEpisodes: number;
  favorite: boolean;
}

/** What to play next for a show: the episode in progress, or the one after the last watched. */
export interface NextUpView {
  episodeId: string;
  fileId: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string | null;
  /** Resume position (seconds), or 0 to start from the beginning. */
  positionSecs: number;
}

export interface ContinueWatchingEntry {
  item: { id: string; type: MediaType; title: string; year: number | null; posterUrl: string | null; backdropUrl: string | null };
  episode: { id: string; seasonNumber: number; episodeNumber: number; title: string | null; stillUrl: string | null } | null;
  fileId: string;
  /** "resume": part-way through; "next": the next episode after one you finished. */
  kind: "resume" | "next";
  positionSecs: number;
  durationSecs: number | null;
  updatedAt: string;
}

/** Sent to the user's other open tabs and devices (blueprint §15: cross-device resume). */
export interface WatchUpdatedEvent {
  type: "watch:updated";
  userId: string;
  libraryItemId: string;
  episodeId: string | null;
}
