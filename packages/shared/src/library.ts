import { z } from "zod";
import type { CastMember, MatchStatus, MetadataProvider } from "./metadata.js";
import type { AudioTrackView, PlaybackDecision, PlaybackSupport } from "./playback.js";
import type { Quality } from "./search.js";
import type { SubtitleTrackView } from "./subtitles.js";
import { WATCH_STATUSES, type ItemWatchState, type NextUpView, type ProgressView } from "./tracking.js";

export const MEDIA_TYPES = ["MOVIE", "TV", "ANIME"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

export const MEDIA_TYPE_LABELS: Record<MediaType, string> = { MOVIE: "Movie", TV: "TV", ANIME: "Anime" };

export const LIBRARY_SORTS = ["added", "title", "year"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

export const libraryQuerySchema = z.object({
  type: z.enum(MEDIA_TYPES).optional(),
  q: z.string().trim().max(200).optional(),
  sort: z.enum(LIBRARY_SORTS).default("added"),
  /** Your watch state for the title. */
  status: z.enum(WATCH_STATUSES).optional(),
  favorites: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});
export type LibraryQuery = z.input<typeof libraryQuerySchema>;

export const deleteLibraryItemQuerySchema = z.object({
  deleteFiles: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

/** Whether a browser can play a container directly, before transcoding exists (Phase 3). */
export type Playability = "yes" | "maybe" | "no";

export function playabilityOf(container: string): Playability {
  switch (container.toLowerCase()) {
    case "mp4":
    case "m4v":
    case "webm":
      return "yes";
    // Chromium-based browsers usually play H.264/AAC MKV and MOV; Safari/Firefox often don't.
    case "mkv":
    case "mov":
      return "maybe";
    default:
      return "no";
  }
}

export interface MediaFileView {
  id: string;
  fileName: string;
  /** Path inside the library folder, for display. */
  relativePath: string;
  sizeBytes: number;
  container: string;
  resolution: string | null;
  playable: Playability;
  /** Languages of the subtitle tracks this file has, e.g. ["en", "fr"]. */
  subtitleLanguages: string[];
}

export interface EpisodeView {
  id: string;
  episodeNumber: number;
  title: string | null;
  overview: string | null;
  airDate: string | null;
  stillUrl: string | null;
  file: MediaFileView | null;
  /** Your progress on this episode. */
  progress: ProgressView | null;
}

export interface SeasonView {
  seasonNumber: number;
  episodes: EpisodeView[];
}

export interface LibraryItemSummary {
  id: string;
  type: MediaType;
  title: string;
  year: number | null;
  posterUrl: string | null;
  addedAt: string;
  fileCount: number;
  episodeCount: number;
  seasonCount: number;
  totalBytes: number;
  resolutions: string[];
  rating: number | null;
  matchStatus: MatchStatus;
  /** Your watch state and favorite (per user). */
  watch: ItemWatchState;
}

export interface LibraryItemDetail extends LibraryItemSummary {
  overview: string | null;
  originalTitle: string | null;
  tagline: string | null;
  backdropUrl: string | null;
  genres: string[];
  runtimeMins: number | null;
  cast: CastMember[];
  metadataProvider: MetadataProvider | null;
  /** Link to the title on TMDB/AniList, once matched. */
  externalUrl: string | null;
  metadataNote: string | null;
  /** Files attached directly to the item (movies). */
  files: MediaFileView[];
  seasons: SeasonView[];
  /** Movies: your progress. */
  progress: ProgressView | null;
  /** TV/anime: the episode to play next. */
  nextUp: NextUpView | null;
  /** TV/anime: you get notified about new episodes. */
  following: boolean;
  /** TV/anime, once followed: "airing" | "ended" | "upcoming" (null if not checked yet). */
  airingStatus: string | null;
}

/** What the player page needs to know about one file. */
export interface PlaybackInfo {
  file: MediaFileView;
  item: { id: string; type: MediaType; title: string; year: number | null };
  episode: { seasonNumber: number; episodeNumber: number; title: string | null } | null;
  subtitles: SubtitleTrackView[];
  /** Whether OpenSubtitles is set up, so the player can offer "Find subtitles". */
  subtitleSearchAvailable: boolean;
  /** Preferred subtitle languages from settings, first = default. */
  preferredLanguages: string[];
  /** What's inside the file (null if it couldn't be probed, e.g. FFmpeg missing). */
  media: {
    durationSecs: number | null;
    video: { codec: string; width: number; height: number; bitDepth: number } | null;
    audioTracks: AudioTrackView[];
  } | null;
  /** How this browser should play it; only present when the player sent its capabilities. */
  decision: PlaybackDecision | null;
  support: PlaybackSupport;
  /** Where you left off (offered as "Resume"). */
  resume: ProgressView | null;
  /** The next episode, for the list at the end. `options` is best first. */
  next: NextEpisodePlay | null;
}

/** One release of the next episode the player can start. */
export interface NextEpisodeOption {
  quality: Quality | null;
  sizeBytes: number;
  seeders: number;
  /** A copy already in the library. */
  fileId: string | null;
  /** A torrent to play while it downloads, when this release is not in the library. */
  stream: { infoHash: string; title: string; sizeBytes: number } | null;
}

/**
 * The next episode, and the releases that can play it, best first.
 * The first option starts on its own if nobody picks one.
 */
export interface NextEpisodePlay {
  seasonNumber: number;
  episodeNumber: number;
  title: string | null;
  options: NextEpisodeOption[];
}
