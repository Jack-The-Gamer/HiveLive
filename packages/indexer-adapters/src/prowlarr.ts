import { TORZNAB_CATEGORIES } from "@hivelive/shared";
import { fetchText, infoHashFromMagnet, toInt, toIso } from "./http.js";
import { IndexerError, type AdapterQuery, type IndexerAdapter, type IndexerConnection, type RawResult } from "./types.js";

/** One item from Prowlarr's GET /api/v1/search. */
export interface ProwlarrRelease {
  guid?: string;
  title?: string;
  size?: number;
  seeders?: number;
  leechers?: number;
  indexer?: string;
  publishDate?: string;
  magnetUrl?: string;
  downloadUrl?: string;
  infoHash?: string;
  categories?: Array<{ id: number }>;
}

export function mapProwlarrRelease(r: ProwlarrRelease): RawResult {
  // Prowlarr's magnetUrl is sometimes an http proxy link rather than a magnet: URI.
  const magnetUri = r.magnetUrl?.startsWith("magnet:") ? r.magnetUrl : undefined;
  const downloadUrl = r.downloadUrl ?? (r.magnetUrl && !magnetUri ? r.magnetUrl : undefined);
  const title = r.title ?? "Untitled";
  return {
    guid: r.guid ?? downloadUrl ?? title,
    title,
    sizeBytes: toInt(r.size),
    seeders: toInt(r.seeders),
    leechers: toInt(r.leechers),
    infoHash: r.infoHash?.toLowerCase() ?? infoHashFromMagnet(magnetUri),
    magnetUri,
    downloadUrl,
    publishedAt: toIso(r.publishDate),
    categories: (r.categories ?? []).map((c) => c.id),
    sourceName: r.indexer,
  };
}

function parseJson<T>(body: string): T {
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new IndexerError("That URL didn't return a Prowlarr response. Check the address.");
  }
}

export const prowlarrAdapter: IndexerAdapter = {
  type: "prowlarr",

  async search(query: AdapterQuery, conn: IndexerConnection): Promise<RawResult[]> {
    const url = new URL(`${conn.baseUrl}/api/v1/search`);
    url.searchParams.set("query", query.text);
    url.searchParams.set("type", "search");
    url.searchParams.set("limit", "100");
    for (const cat of TORZNAB_CATEGORIES[query.type]) url.searchParams.append("categories", String(cat));

    const body = await fetchText(url, { headers: { "X-Api-Key": conn.apiKey }, signal: query.signal });
    const releases = parseJson<unknown>(body);
    if (!Array.isArray(releases)) throw new IndexerError("Prowlarr sent an unexpected search response");
    return (releases as ProwlarrRelease[]).map(mapProwlarrRelease);
  },

  async testConnection(conn: IndexerConnection, signal?: AbortSignal): Promise<void> {
    const body = await fetchText(`${conn.baseUrl}/api/v1/system/status`, {
      headers: { "X-Api-Key": conn.apiKey },
      signal,
    });
    const status = parseJson<{ appName?: string }>(body);
    if (status.appName?.toLowerCase() !== "prowlarr") {
      throw new IndexerError("That URL answered, but it isn't Prowlarr. Check the address.");
    }
  },
};
