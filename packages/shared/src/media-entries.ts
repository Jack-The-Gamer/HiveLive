import { normalizeIndexTitle } from "./p2p-index.js";
import { parseRelease } from "./release.js";
import type { Quality, SearchResult, SearchSort } from "./search.js";

const QUALITY_BONUS: Record<Quality, number> = {
  "2160p": 0.6,
  "1080p": 0.45,
  "720p": 0.3,
  "480p": 0.15,
};

/** Releases of one episode, or of a whole season when `episodes` is empty. */
export interface EpisodeGroup {
  key: string;
  episodes: number[];
  label: string;
  versions: SearchResult[];
}

/** One season of a show, with its episodes and any full-season release. */
export interface SeasonGroup {
  season: number;
  episodes: EpisodeGroup[];
}

/**
 * One film or show. A film lists its versions directly. A show lists seasons, then episodes, then versions.
 * Nothing is dropped because it scored low.
 */
export interface MediaEntry {
  key: string;
  title: string;
  year: number | null;
  versions: SearchResult[];
  seasons: SeasonGroup[];
}

/**
 * A file already in the library counts as a swarm this healthy. A remote release replaces it only when
 * people are seeding that release in greater numbers, with resolution as a nudge.
 */
export const OWNED_RELEASE_SEEDERS = 40;

/** One release auto-play can start: a library file, or a torrent someone is seeding. */
export interface EpisodeRelease {
  fileId: string | null;
  infoHash: string | null;
  title: string;
  sizeBytes: number;
  quality: Quality | null;
  seeders: number;
  listedBy?: number;
}

/**
 * How strongly this release should lead the others of the same episode or film. Seeding is reliability,
 * the number of installs listing it is confidence, and resolution only nudges two otherwise equal releases apart.
 */
export function versionConfidence(result: SearchResult): number {
  const seeding = Math.max(0, result.seeders);
  const listed = Math.max(seeding, result.listedBy ?? seeding);
  const quality = result.quality ? QUALITY_BONUS[result.quality] : 0;
  return Math.log2(1 + seeding) + 0.5 * Math.log2(1 + listed) + quality;
}

/**
 * The release auto-play should start. A torrent nobody is seeding is skipped. A library file wins a tie,
 * because it can play immediately.
 */
export function pickEpisodeRelease(releases: EpisodeRelease[]): EpisodeRelease | null {
  let best: EpisodeRelease | null = null;
  let score = -Infinity;
  for (const release of releases) {
    if (!release.fileId && !(release.infoHash && release.seeders > 0)) continue;
    const next = versionConfidence({
      id: release.fileId ?? release.infoHash ?? release.title,
      title: release.title,
      sizeBytes: release.sizeBytes,
      seeders: release.seeders,
      leechers: 0,
      indexerName: "",
      publishedAt: null,
      quality: release.quality,
      infoHash: release.infoHash,
      magnetUri: null,
      listedBy: release.listedBy,
    });
    if (next > score || (next === score && release.fileId && !best?.fileId)) {
      best = release;
      score = next;
    }
  }
  return best;
}

/** Every release on an entry, films and shows alike. */
export function entryVersions(entry: MediaEntry): SearchResult[] {
  return [...entry.versions, ...entry.seasons.flatMap((season) => season.episodes.flatMap((episode) => episode.versions))];
}

/** Groups a flat search list into films and shows. Releases stay listed and are ordered, never dropped. */
export function groupSearchResults(results: SearchResult[], sort: SearchSort = "seeders"): MediaEntry[] {
  const groups = new Map<string, { title: string; year: number | null; items: ParsedHit[] }>();

  results.forEach((result, index) => {
    const parsed = parseRelease(result.title);
    const title = parsed.title || result.title;
    const key = [normalizeIndexTitle(title) || result.title.toLowerCase(), parsed.year ?? ""].join("\0");
    const group = groups.get(key) ?? { title, year: parsed.year, items: [] };
    group.items.push({ result, index, season: parsed.season, episodes: parsed.episodes });
    groups.set(key, group);
  });

  const compare = (a: SearchResult, b: SearchResult): number => {
    if (sort === "size" && a.sizeBytes !== b.sizeBytes) return b.sizeBytes - a.sizeBytes;
    if (sort === "age") {
      const byAge = (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
      if (byAge !== 0) return byAge;
    }
    if (sort === "relevance") return 0;
    return versionConfidence(b) - versionConfidence(a);
  };

  const entries = [...groups.entries()].map(([key, group]) => {
    const versions = group.items
      .filter((item) => item.season == null)
      .sort((a, b) => compare(a.result, b.result) || a.index - b.index)
      .map((item) => item.result);
    const seasons = groupSeasons(
      group.items.filter((item) => item.season != null),
      compare,
    );
    return {
      key,
      title: group.title,
      year: group.year,
      versions,
      seasons,
      firstIndex: Math.min(...group.items.map((item) => item.index)),
    };
  });

  entries.sort((a, b) => {
    if (sort === "relevance") return a.firstIndex - b.firstIndex;
    const best = (entry: (typeof entries)[number]) =>
      entryVersions(entry)
        .slice()
        .sort((left, right) => compare(left, right))[0]!;
    return compare(best(a), best(b)) || a.firstIndex - b.firstIndex;
  });

  return entries.map(({ key, title, year, versions, seasons }) => ({ key, title, year, versions, seasons }));
}

interface ParsedHit {
  result: SearchResult;
  index: number;
  season: number | null;
  episodes: number[];
}

function groupSeasons(items: ParsedHit[], compare: (a: SearchResult, b: SearchResult) => number): SeasonGroup[] {
  const bySeason = new Map<number, ParsedHit[]>();
  for (const item of items) {
    const season = item.season ?? 0;
    const list = bySeason.get(season) ?? [];
    list.push(item);
    bySeason.set(season, list);
  }

  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, seasonItems]) => ({
      season,
      episodes: groupEpisodes(season, seasonItems, compare),
    }));
}

function groupEpisodes(season: number, items: ParsedHit[], compare: (a: SearchResult, b: SearchResult) => number): EpisodeGroup[] {
  const byEpisode = new Map<string, ParsedHit[]>();
  for (const item of items) {
    const key = item.episodes.join("-");
    const list = byEpisode.get(key) ?? [];
    list.push(item);
    byEpisode.set(key, list);
  }

  return [...byEpisode.entries()]
    .sort((a, b) => episodeOrder(a[1][0]!.episodes) - episodeOrder(b[1][0]!.episodes))
    .map(([key, episodeItems]) => {
      const episodes = episodeItems[0]!.episodes;
      const versions = episodeItems
        .slice()
        .sort((a, b) => compare(a.result, b.result) || a.index - b.index)
        .map((item) => item.result);
      return { key: `${season}:${key}`, episodes, label: episodeLabel(episodes), versions };
    });
}

/** Full-season packs lead the season. Numbered episodes follow in order. */
function episodeOrder(episodes: number[]): number {
  return episodes.length === 0 ? -1 : Math.min(...episodes);
}

function episodeLabel(episodes: number[]): string {
  if (episodes.length === 0) return "Full season";
  if (episodes.length === 1) return `Episode ${episodes[0]}`;
  return `Episodes ${episodes.join(", ")}`;
}
