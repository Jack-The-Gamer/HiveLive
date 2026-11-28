import { z } from "zod";
import { QUALITIES, SEARCH_TYPES, type Quality, type SearchType } from "./search.js";

/** Shown on search results that came from the P2P index, and the name of that source in the status bar. */
export const P2P_INDEX_NAME = "P2P Library";

/** How long a peer's "I'm seeding this" claim counts. */
export const P2P_PEER_TTL_MS = 48 * 60 * 60 * 1000;

/** One announce request. A large library is published in one batch up to this size. */
export const P2P_MAX_ENTRIES = 2000;

/** Bumped in the key-value store so cached searches pick up a new index. */
export const SEARCH_CACHE_GENERATION_KEY = "hl:search:gen";

/** AppSetting keys. The network key lives in valueEnc on the settings row. */
export const P2P_SETTINGS_KEY = "p2p-index";
export const P2P_STATUS_KEY = "p2p-index-status";

export const p2pStoredSettingsSchema = z.object({
  contribute: z.boolean(),
  paused: z.boolean(),
  scope: z.enum(["all", "selected"]),
  libraryItemIds: z.array(z.string()),
  acceptRemote: z.boolean(),
  coordinatorUrl: z.string().nullable(),
  peerId: z.string().regex(/^[a-f0-9]{32}$/),
});
export type P2pStoredSettings = z.infer<typeof p2pStoredSettingsSchema>;

export const p2pStoredStatusSchema = z.object({
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  publishedCount: z.number().int().nonnegative(),
  seedingCount: z.number().int().nonnegative(),
  /** True once contribution has paused or resumed torrents in the download client. */
  clientManaged: z.boolean(),
});
export type P2pStoredStatus = z.infer<typeof p2pStoredStatusSchema>;

export const EMPTY_P2P_STATUS: P2pStoredStatus = {
  lastSyncAt: null,
  lastError: null,
  publishedCount: 0,
  seedingCount: 0,
  clientManaged: false,
};

const MEDIA_TYPES = ["movie", "tv", "anime"] as const;
export type P2pMediaType = (typeof MEDIA_TYPES)[number];

const httpUrl = z
  .string()
  .trim()
  .url({ protocol: /^https?$/, error: "Enter a full http:// or https:// URL" })
  .transform((u) => u.replace(/\/+$/, ""));

export const p2pSettingsUpdateSchema = z.object({
  contribute: z.boolean().optional(),
  paused: z.boolean().optional(),
  scope: z.enum(["all", "selected"]).optional(),
  libraryItemIds: z.array(z.string().min(1).max(64)).max(500).optional(),
  acceptRemote: z.boolean().optional(),
  coordinatorUrl: z.union([httpUrl, z.literal(""), z.null()]).optional(),
  /** The key from the HiveLive that runs the index. Empty keeps the saved one. */
  networkKey: z
    .string()
    .trim()
    .min(16, "The network key is too short")
    .max(200)
    .regex(/^[A-Za-z0-9_-]+$/, "The network key should be the one HiveLive showed you")
    .optional(),
  regenerateKey: z.boolean().optional(),
});
export type P2pSettingsUpdate = z.infer<typeof p2pSettingsUpdateSchema>;

export interface P2pIndexSettingsView {
  contribute: boolean;
  paused: boolean;
  scope: "all" | "selected";
  libraryItemIds: string[];
  acceptRemote: boolean;
  coordinatorUrl: string | null;
  /** Random id for this server. Not an account name. */
  peerId: string;
  /** Shared with the other HiveLive servers on this index. Null until one exists. Admins only. */
  networkKey: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  publishedCount: number;
  seedingCount: number;
}

/** A library file that can be listed. Several files can share one infohash (a season pack). */
export interface ContributionFile {
  infoHash: string;
  title: string;
  year: number | null;
  mediaType: P2pMediaType;
  tmdbId: number | null;
  sizeBytes: number;
  quality: Quality | null;
  language: string | null;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
}

export const p2pEntrySchema = z.object({
  infoHash: z
    .string()
    .regex(/^[a-f0-9]{40}$/i, "Infohash must be 40 hex characters")
    .transform((s) => s.toLowerCase()),
  title: z.string().trim().min(1).max(300),
  normalizedTitle: z.string().trim().min(1).max(300),
  mediaType: z.enum(MEDIA_TYPES),
  year: z.number().int().min(1800).max(2200).nullable(),
  season: z.number().int().min(0).max(200).nullable(),
  episode: z.number().int().min(0).max(10000).nullable(),
  quality: z.enum(QUALITIES).nullable(),
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .nullable(),
  tmdbId: z.number().int().positive().nullable(),
  sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  metadataHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type P2pWireEntry = z.infer<typeof p2pEntrySchema>;

export const p2pAnnounceSchema = z.object({
  peerId: z.string().regex(/^[a-f0-9]{32}$/, "Unrecognised peer id"),
  entries: z.array(p2pEntrySchema.extend({ seeding: z.boolean() })).max(P2P_MAX_ENTRIES),
});
export type P2pAnnounce = z.infer<typeof p2pAnnounceSchema>;

export const p2pSearchParamsSchema = z.object({
  q: z.string().trim().min(2).max(200),
  type: z.enum(SEARCH_TYPES).default("all"),
});

export interface P2pHit extends P2pWireEntry {
  seeders: number;
}

export const p2pSearchResponseSchema = z.object({
  results: z.array(p2pEntrySchema.extend({ seeders: z.number().int().nonnegative() })),
});

/** Lowercased words and digits, for matching a search to a title. */
export function normalizeIndexTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function magnetFor(infoHash: string, displayName: string): string {
  return `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(displayName)}`;
}

const QUALITY_RANK: Record<Quality, number> = { "480p": 1, "720p": 2, "1080p": 3, "2160p": 4 };

function betterQuality(a: Quality | null, b: Quality | null): Quality | null {
  if (!a) return b;
  if (!b) return a;
  return QUALITY_RANK[a] >= QUALITY_RANK[b] ? a : b;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Title people see in search. Season packs name the season; a single episode names the episode. */
export function p2pDisplayTitle(entry: {
  title: string;
  year: number | null;
  mediaType: P2pMediaType;
  season: number | null;
  episode: number | null;
  episodeTitle: string | null;
}): string {
  const title = entry.title.trim() || "Untitled";
  if (entry.mediaType !== "movie" && entry.season != null && entry.episode != null) {
    const code = `S${pad2(entry.season)}E${pad2(entry.episode)}`;
    const ep = entry.episodeTitle?.trim();
    return `${title} ${code}${ep ? ` ${ep}` : ""}`.slice(0, 300);
  }
  if (entry.mediaType !== "movie" && entry.season != null) {
    return `${title} S${pad2(entry.season)}`.slice(0, 300);
  }
  return (entry.year ? `${title} (${entry.year})` : title).slice(0, 300);
}

function indexText(entry: {
  title: string;
  year: number | null;
  mediaType: P2pMediaType;
  season: number | null;
  episode: number | null;
}): string {
  const base = normalizeIndexTitle(entry.title);
  const year = entry.year ? String(entry.year) : "";
  let code = "";
  if (entry.mediaType !== "movie" && entry.season != null) {
    code = entry.episode != null ? `s${pad2(entry.season)}e${pad2(entry.episode)}` : `s${pad2(entry.season)}`;
  }
  return [base, year, code].filter(Boolean).join(" ").slice(0, 300);
}

export type P2pEntryDraft = Omit<P2pWireEntry, "metadataHash">;

/** Groups files that share an infohash into one index entry. Skips hashes that aren't 40 hex characters. */
export function buildP2pEntries(files: ContributionFile[]): P2pEntryDraft[] {
  const groups = new Map<string, ContributionFile[]>();
  for (const file of files) {
    const infoHash = file.infoHash.toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(infoHash)) continue;
    const list = groups.get(infoHash) ?? [];
    list.push({ ...file, infoHash });
    groups.set(infoHash, list);
  }

  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const seasons = new Set(group.map((f) => f.season));
    const season = seasons.size === 1 ? first.season : null;
    const episode = group.length === 1 ? first.episode : null;
    const draft = {
      infoHash: first.infoHash,
      mediaType: first.mediaType,
      year: group.find((f) => f.year != null)?.year ?? null,
      season,
      episode,
      quality: group.reduce<Quality | null>((q, f) => betterQuality(q, f.quality), null),
      language: group.find((f) => f.language)?.language ?? null,
      tmdbId: group.find((f) => f.tmdbId)?.tmdbId ?? null,
      sizeBytes: Math.max(0, ...group.map((f) => f.sizeBytes)),
      title: "",
      normalizedTitle: "",
    };
    const title = p2pDisplayTitle({
      ...draft,
      title: first.title,
      episodeTitle: group.length === 1 ? first.episodeTitle : null,
    });
    return { ...draft, title, normalizedTitle: indexText({ ...draft, title: first.title }) || "untitled" };
  });
}

/**
 * Where this server reads and writes. A coordinator URL means "use that HiveLive".
 * Accepting remote peers means this server's own table is part of the index too.
 */
export function p2pTargets(settings: { contribute: boolean; acceptRemote: boolean; coordinatorUrl: string | null }): {
  searchLocal: boolean;
  searchRemote: boolean;
  publishLocal: boolean;
  publishRemote: boolean;
} {
  const remote = settings.coordinatorUrl !== null;
  return {
    searchLocal: settings.acceptRemote || (settings.contribute && !remote),
    searchRemote: remote,
    publishLocal: settings.acceptRemote || !remote,
    publishRemote: remote,
  };
}

export function p2pActive(settings: { contribute: boolean; acceptRemote: boolean; coordinatorUrl: string | null }): boolean {
  return settings.contribute || settings.acceptRemote || settings.coordinatorUrl !== null;
}
