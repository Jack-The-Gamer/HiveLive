import { P2P_INDEX_NAME, type SearchParams, type SearchResult } from "@hivelive/shared";

const GB = 1024 ** 3;

function relevance(title: string, words: string[]): number {
  const t = title.toLowerCase();
  return words.filter((w) => t.includes(w)).length / Math.max(words.length, 1);
}

/** Quality/seeder/size filters and sorting. Applied after the cache, so changing filters never re-queries indexers. */
export function applySearchFilters<T extends SearchResult>(results: T[], params: SearchParams): T[] {
  const maxBytes = params.maxSizeGB ? params.maxSizeGB * GB : Infinity;
  const filtered = results.filter(
    (r) =>
      r.seeders >= params.minSeeders &&
      r.sizeBytes <= maxBytes &&
      (params.quality.length === 0 || (r.quality !== null && params.quality.includes(r.quality))),
  );

  const bySeeders = (a: T, b: T) => b.seeders - a.seeders || p2pRank(b) - p2pRank(a);
  switch (params.sort) {
    case "seeders":
      return filtered.sort(bySeeders);
    case "size":
      return filtered.sort((a, b) => b.sizeBytes - a.sizeBytes || p2pRank(b) - p2pRank(a));
    case "age":
      return filtered.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") || p2pRank(b) - p2pRank(a));
    case "relevance": {
      const words = params.q.toLowerCase().split(/\s+/).filter(Boolean);
      const score = new Map(filtered.map((r) => [r, relevance(r.title, words) + (r.indexerName === P2P_INDEX_NAME ? 0.15 : 0)]));
      return filtered.sort((a, b) => score.get(b)! - score.get(a)! || bySeeders(a, b));
    }
  }
}

function p2pRank(result: SearchResult): number {
  return result.indexerName === P2P_INDEX_NAME ? 1 : 0;
}
