import { z } from "zod";

export const SEARCH_TYPES = ["all", "movie", "tv", "anime"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

export const QUALITIES = ["2160p", "1080p", "720p", "480p"] as const;
export type Quality = (typeof QUALITIES)[number];

export const SEARCH_SORTS = ["seeders", "relevance", "size", "age"] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

/** Query string for GET /search. `quality` arrives as a comma-separated list. */
export const searchParamsSchema = z.object({
  q: z.string().trim().min(2, "Type at least 2 characters").max(200),
  type: z.enum(SEARCH_TYPES).default("all"),
  quality: z.preprocess(
    (v) => (v === undefined || v === "" ? [] : typeof v === "string" ? v.split(",") : v),
    z.array(z.enum(QUALITIES)),
  ),
  minSeeders: z.coerce.number().int().min(0).default(0),
  maxSizeGB: z.coerce.number().positive().optional(),
  sort: z.enum(SEARCH_SORTS).default("seeders"),
});
export type SearchParams = z.output<typeof searchParamsSchema>;

export interface SearchResult {
  /** Stable id for this result, used later to add it to the library. */
  id: string;
  title: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  /** The upstream tracker name when the aggregator reports it, else the configured indexer name. */
  indexerName: string;
  publishedAt: string | null;
  quality: Quality | null;
  infoHash: string | null;
  magnetUri: string | null;
  /**
   * Installs that listed this torrent recently, including ones not seeding right now.
   * Absent for an indexer result, where only the swarm size is known.
   */
  listedBy?: number;
  /**
   * This install played the file and it didn't match the claimed picture or runtime.
   * It stays in the list and sorts last. Nothing about that is sent to anyone else.
   */
  sortLast?: boolean;
}

export interface IndexerSearchStatus {
  indexerId: string;
  name: string;
  ok: boolean;
  resultCount: number;
  latencyMs: number | null;
  error: string | null;
}

export interface SearchResponse {
  results: SearchResult[];
  /** Results before quality/seeder/size filters, so the UI can say "N hidden by filters". */
  totalBeforeFilters: number;
  indexers: IndexerSearchStatus[];
  cached: boolean;
}

/** Best-effort resolution from a release title. Full parsing arrives with metadata (Phase 2). */
export function parseQuality(title: string): Quality | null {
  if (/\b(2160p|4k|uhd)\b/i.test(title)) return "2160p";
  if (/\b1080[pi]\b/i.test(title)) return "1080p";
  if (/\b720p\b/i.test(title)) return "720p";
  if (/\b(480p|576p|sd|dvdrip)\b/i.test(title)) return "480p";
  return null;
}

/** Newznab/Torznab category ids for each search type. */
export const TORZNAB_CATEGORIES: Record<SearchType, number[]> = {
  all: [],
  movie: [2000],
  tv: [5000],
  anime: [5070],
};
