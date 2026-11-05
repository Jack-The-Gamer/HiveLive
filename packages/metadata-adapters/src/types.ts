import type { CastMember, MediaType, MetadataProvider } from "@hivelive/shared";

export interface ProviderCandidate {
  provider: MetadataProvider;
  externalId: string;
  type: MediaType;
  title: string;
  originalTitle: string | null;
  /** Other known titles (e.g. AniList romaji/native), used for matching. */
  altTitles: string[];
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  /** 0..10, when the provider has enough votes. */
  rating: number | null;
  popularity: number;
  /** Genre names, where the provider includes them (trending, recommendations, genre lists). */
  genres?: string[];
}

export interface ProviderDetails {
  provider: MetadataProvider;
  externalId: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  tagline: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  genres: string[];
  /** 0..10 */
  rating: number | null;
  runtimeMins: number | null;
  cast: CastMember[];
}

export interface EpisodeDetails {
  episodeNumber: number;
  title: string | null;
  overview: string | null;
  airDate: Date | null;
  stillUrl: string | null;
}

/** A failure whose message is safe and useful to show (bad key, provider down, ...). */
export class MetadataError extends Error {}
