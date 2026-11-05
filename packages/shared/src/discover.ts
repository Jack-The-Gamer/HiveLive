import type { MediaType } from "./library.js";
import type { MetadataProvider } from "./metadata.js";

export interface DiscoverItem {
  /** Unique within the response, e.g. "tmdb:MOVIE:10331" or "library:<id>". */
  key: string;
  provider: MetadataProvider | "library";
  type: MediaType;
  title: string;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  /** 0..10 */
  rating: number | null;
  /** Set when this title is already in the library. */
  libraryItemId: string | null;
  /** What to type into Search to find downloads for it. */
  searchQuery: string;
}

export interface DiscoverRow {
  id: "trending-movies" | "trending-tv" | "trending-anime" | "recently-added";
  title: string;
  items: DiscoverItem[];
  /** Why the row is empty, if it failed (provider down, ...). */
  error: string | null;
  /** True when the row needs a TMDB key that isn't configured. */
  needsTmdbKey: boolean;
}

export interface DiscoverResponse {
  /** A few trending titles with backdrops, for the hero carousel. */
  hero: DiscoverItem[];
  rows: DiscoverRow[];
}
