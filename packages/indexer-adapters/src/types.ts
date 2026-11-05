import type { IndexerType, SearchType } from "@hivelive/shared";

export interface IndexerConnection {
  baseUrl: string;
  apiKey: string;
}

export interface AdapterQuery {
  text: string;
  type: SearchType;
  signal?: AbortSignal;
}

/** A result as an indexer reports it, before HiveLive adds ids, quality, etc. */
export interface RawResult {
  guid: string;
  title: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  infoHash?: string;
  magnetUri?: string;
  /** .torrent download link. Often embeds the indexer API key, so it must stay server-side. */
  downloadUrl?: string;
  publishedAt?: string;
  categories: number[];
  /** Upstream tracker name, when an aggregator (Jackett/Prowlarr) reports it. */
  sourceName?: string;
}

/**
 * Indexer plugin interface (blueprint §11). Built-in adapters and future
 * third-party plugins implement the same shape.
 */
export interface IndexerAdapter {
  type: IndexerType;
  search(query: AdapterQuery, conn: IndexerConnection): Promise<RawResult[]>;
  /** Resolves if the indexer is reachable and the key works; throws IndexerError otherwise. */
  testConnection(conn: IndexerConnection, signal?: AbortSignal): Promise<void>;
}

/** An error whose message is safe and useful to show the user. */
export class IndexerError extends Error {}
