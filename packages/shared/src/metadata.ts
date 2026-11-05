import { z } from "zod";
import type { MediaType } from "./library.js";

export const METADATA_PROVIDERS = ["tmdb", "anilist"] as const;
export type MetadataProvider = (typeof METADATA_PROVIDERS)[number];

export const MATCH_STATUSES = ["UNMATCHED", "MATCHED", "NEEDS_REVIEW"] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

export interface CastMember {
  name: string;
  character: string | null;
  /** Remote image URL as stored; views turn it into a cached /images URL. */
  photoUrl: string | null;
}

/** One possible match, shown in the "Fix match" picker. */
export interface MetadataCandidate {
  provider: MetadataProvider;
  externalId: string;
  type: MediaType;
  title: string;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  posterUrl: string | null;
  /** 0..1, how well it matches the library item's title/year. */
  score: number;
}

export const matchSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  year: z.coerce.number().int().min(1870).max(2100).optional(),
});

export const applyMatchSchema = z.object({
  provider: z.enum(METADATA_PROVIDERS),
  externalId: z.string().min(1).max(50),
});

export const metadataSettingsInputSchema = z.object({
  /** TMDB v3 API key or v4 read access token. */
  tmdbApiKey: z.string().trim().min(16, "That doesn't look like a TMDB key").max(1000),
});

export interface MetadataSettingsView {
  tmdb: { configured: boolean };
  /** AniList needs no key; always available. */
  anilist: { configured: true };
}
