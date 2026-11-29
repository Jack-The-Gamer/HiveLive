import { createHash } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { KeyValueStore } from "@hivelive/runtime";
import { loadBadPlays, type IndexerConfig, type PrismaClient } from "@hivelive/db";
import {
  builtInAdapters,
  IndexerError,
  type IndexerAdapter,
  type IndexerConnection,
  type RawResult,
} from "@hivelive/indexer-adapters";
import type { PluginManager } from "@hivelive/plugins";
import { PluginIndexerAdapter } from "./plugin-indexer.js";
import {
  parseQuality,
  P2P_INDEX_NAME,
  SEARCH_CACHE_GENERATION_KEY,
  type IndexerHealth,
  type IndexerSearchStatus,
  type IndexerTestResult,
  isPluginType,
  pluginIdOf,
  type IndexerKind,
  type IndexerType,
  type IndexerView,
  type SearchParams,
  type SearchResponse,
  type SearchResult,
  type SearchType,
} from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import type { SecretBox } from "@hivelive/shared/node";
import { applySearchFilters } from "./search-filters.js";

/** A result as cached server-side. downloadUrl/guid never leave the server (they can embed API keys). */
export interface StoredResult extends SearchResult {
  indexerId: string;
  guid: string;
  downloadUrl: string | null;
}

interface HealthState {
  consecutiveFailures: number;
  pausedUntil: number;
  lastError: string | null;
  lastLatencyMs: number | null;
  lastCheckedAt: string | null;
}

interface CombinedResults {
  results: StoredResult[];
  indexers: IndexerSearchStatus[];
}

const CACHE_TTL_SECONDS = 600;
/** Longer than the search cache, so results on screen stay downloadable for a while. */
const RESULT_TTL_SECONDS = 6 * 3600;
const resultKey = (id: string) => `hl:result:${id}`;
const MAX_RESULTS = 300;
/** Circuit breaker: after this many failures in a row, skip the indexer for PAUSE_MS. */
const FAILURE_THRESHOLD = 3;
const PAUSE_MS = 60_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function dedupeKey(r: StoredResult): string {
  return r.infoHash ?? `t:${r.title.toLowerCase().replace(/\W+/g, " ").trim()}|${r.sizeBytes}`;
}

/** Same torrent from several indexers: keep the P2P listing when there is one, otherwise the healthiest swarm. */
function dedupe(results: StoredResult[]): StoredResult[] {
  const best = new Map<string, StoredResult>();
  for (const incoming of results) {
    const key = dedupeKey(incoming);
    const existing = best.get(key);
    if (!existing) {
      best.set(key, incoming);
      continue;
    }
    const winner = preferResult(existing, incoming);
    const other = winner === existing ? incoming : existing;
    if (winner.infoHash && winner.infoHash === other.infoHash) {
      winner.seeders = Math.max(winner.seeders, other.seeders);
      winner.leechers = Math.max(winner.leechers, other.leechers);
    }
    best.set(key, winner);
  }
  return [...best.values()];
}

function preferResult(existing: StoredResult, incoming: StoredResult): StoredResult {
  const existingP2p = existing.indexerName === P2P_INDEX_NAME;
  const incomingP2p = incoming.indexerName === P2P_INDEX_NAME;
  if (incomingP2p !== existingP2p) return incomingP2p ? incoming : existing;
  return incoming.seeders > existing.seeders ? incoming : existing;
}

function toPublic(r: StoredResult, bad: Set<string>): SearchResult {
  return {
    id: r.id,
    title: r.title,
    sizeBytes: r.sizeBytes,
    seeders: r.seeders,
    leechers: r.leechers,
    indexerName: r.indexerName,
    publishedAt: r.publishedAt,
    quality: r.quality,
    infoHash: r.infoHash,
    magnetUri: r.magnetUri,
    listedBy: r.listedBy,
    ...(r.infoHash && bad.has(r.infoHash.toLowerCase()) ? { sortLast: true } : {}),
  };
}

export interface P2pSearchSource {
  search(q: string, type: SearchType): Promise<{ results: StoredResult[]; status: IndexerSearchStatus | null }>;
}

export interface IndexerServiceDeps {
  prisma: PrismaClient;
  kv: KeyValueStore;
  secrets: SecretBox;
  log: FastifyBaseLogger;
  adapters?: Record<IndexerType, IndexerAdapter>;
  timeoutMs?: number;
  /** For "plugin:<id>" indexers (blueprint §11). */
  plugins?: PluginManager;
  /** HiveLive's own index, queried alongside Jackett/Prowlarr. Omitted in tests that don't use it. */
  p2p?: P2pSearchSource;
}

/** Fans searches out to every enabled indexer in parallel, then merges, dedupes, caches and filters (blueprint §5.2). */
export class IndexerService {
  private readonly health = new Map<string, HealthState>();
  private readonly adapters: Record<IndexerType, IndexerAdapter>;
  private readonly timeoutMs: number;

  constructor(private readonly deps: IndexerServiceDeps) {
    this.adapters = deps.adapters ?? builtInAdapters;
    this.timeoutMs = deps.timeoutMs ?? 8_000;
  }

  // ---- health / circuit breaker ----

  private state(id: string): HealthState {
    let s = this.health.get(id);
    if (!s) {
      s = { consecutiveFailures: 0, pausedUntil: 0, lastError: null, lastLatencyMs: null, lastCheckedAt: null };
      this.health.set(id, s);
    }
    return s;
  }

  private recordSuccess(id: string, latencyMs: number): void {
    Object.assign(this.state(id), {
      consecutiveFailures: 0,
      pausedUntil: 0,
      lastError: null,
      lastLatencyMs: latencyMs,
      lastCheckedAt: new Date().toISOString(),
    });
  }

  private recordFailure(id: string, message: string): void {
    const s = this.state(id);
    s.consecutiveFailures += 1;
    s.lastError = message;
    s.lastCheckedAt = new Date().toISOString();
    if (s.consecutiveFailures >= FAILURE_THRESHOLD) s.pausedUntil = Date.now() + PAUSE_MS;
  }

  healthOf(id: string): IndexerHealth {
    const s = this.state(id);
    return {
      healthy: s.pausedUntil <= Date.now() && s.lastError === null,
      lastError: s.lastError,
      lastLatencyMs: s.lastLatencyMs,
      lastCheckedAt: s.lastCheckedAt,
    };
  }

  forget(id: string): void {
    this.health.delete(id);
  }

  toView(c: IndexerConfig): IndexerView {
    return {
      id: c.id,
      name: c.name,
      type: c.type as IndexerKind,
      baseUrl: c.baseUrl,
      enabled: c.enabled,
      priority: c.priority,
      createdAt: c.createdAt.toISOString(),
      health: this.healthOf(c.id),
    };
  }

  /** A plugin indexer type must name an enabled indexer plugin. Throws HttpError 422 otherwise. */
  async checkType(type: string): Promise<void> {
    if (!isPluginType(type)) return;
    const manifest = this.deps.plugins ? await this.deps.plugins.manifest(pluginIdOf(type)) : null;
    const enabled = manifest ? (await this.deps.plugins!.enabledOfKind("indexer")).some((m) => m.id === manifest.id) : false;
    if (!manifest || manifest.kind !== "indexer" || !enabled) {
      throw new HttpError(422, "UNKNOWN_PLUGIN", "That indexer plugin isn't installed and enabled (Settings → Plugins).");
    }
  }

  // ---- connections ----

  private adapterFor(type: string): IndexerAdapter {
    if (isPluginType(type) && this.deps.plugins) return new PluginIndexerAdapter(this.deps.plugins, pluginIdOf(type));
    const adapter = this.adapters[type as IndexerType];
    if (!adapter) throw new IndexerError(`Unknown indexer type "${type}"`);
    return adapter;
  }

  private connectionFor(c: IndexerConfig): IndexerConnection {
    try {
      return { baseUrl: c.baseUrl, apiKey: this.deps.secrets.decrypt(c.apiKeyEnc) };
    } catch {
      throw new IndexerError("The stored API key can't be decrypted (HIVELIVE_MASTER_KEY changed?). Re-enter it.");
    }
  }

  /** Tests an unsaved or saved connection. Throws HttpError 400 with a readable reason on failure. */
  async testConnection(type: string, conn: IndexerConnection | IndexerConfig): Promise<IndexerTestResult> {
    const started = performance.now();
    const savedId = "apiKeyEnc" in conn ? conn.id : null;
    try {
      const connection = "apiKeyEnc" in conn ? this.connectionFor(conn) : conn;
      await this.adapterFor(type).testConnection(connection, AbortSignal.timeout(this.timeoutMs));
      const latencyMs = Math.round(performance.now() - started);
      if (savedId) this.recordSuccess(savedId, latencyMs);
      return { ok: true, latencyMs };
    } catch (err) {
      const message = err instanceof IndexerError ? err.message : "Unexpected error while testing the connection";
      if (!(err instanceof IndexerError)) this.deps.log.error({ err }, "indexer test failed");
      if (savedId) this.recordFailure(savedId, message);
      throw new HttpError(400, "INDEXER_UNREACHABLE", message);
    }
  }

  // ---- search ----

  /** Call whenever indexer config changes so stale cached results aren't served. */
  async invalidateCache(): Promise<void> {
    await this.deps.kv.incr(SEARCH_CACHE_GENERATION_KEY);
  }

  async search(params: SearchParams): Promise<SearchResponse> {
    const { results, indexers, cached } = await this.combined(params.q, params.type);
    const filtered = applySearchFilters([...results], params).slice(0, MAX_RESULTS);
    const bad = await loadBadPlays(this.deps.prisma);
    return { results: filtered.map((result) => toPublic(result, bad)), totalBeforeFilters: results.length, indexers, cached };
  }

  /** Full (unfiltered) result set for a query, from cache when possible. */
  private async combined(q: string, type: SearchType): Promise<CombinedResults & { cached: boolean }> {
    const { kv, prisma } = this.deps;
    const gen = (await kv.get(SEARCH_CACHE_GENERATION_KEY)) ?? "0";
    const cacheKey = `hl:search:${gen}:${sha256(JSON.stringify([q.toLowerCase(), type]))}`;

    const hit = await kv.get(cacheKey);
    if (hit) return { ...(JSON.parse(hit) as CombinedResults), cached: true };

    const configs = await prisma.indexerConfig.findMany({
      where: { enabled: true },
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
    });
    const [perIndexer, p2p] = await Promise.all([
      Promise.all(configs.map((c) => this.searchOne(c, q, type))),
      this.deps.p2p ? this.deps.p2p.search(q, type) : Promise.resolve({ results: [], status: null }),
    ]);
    const combined: CombinedResults = {
      results: dedupe([...p2p.results, ...perIndexer.flatMap((p) => p.results)]),
      indexers: [...perIndexer.map((p) => p.status), ...(p2p.status ? [p2p.status] : [])],
    };

    // Don't cache a total outage; the next search should retry.
    if (combined.indexers.some((i) => i.ok)) {
      await kv.setMany([
        { key: cacheKey, value: JSON.stringify(combined), ttlSeconds: CACHE_TTL_SECONDS },
        // Each result is also kept by id, so "Download" can find it (with its private download URL).
        ...combined.results.map((r) => ({ key: resultKey(r.id), value: JSON.stringify(r), ttlSeconds: RESULT_TTL_SECONDS })),
      ]);
    }
    return { ...combined, cached: false };
  }

  /** A result from a recent search, including server-only fields. Null once it has expired. */
  async getStoredResult(id: string): Promise<StoredResult | null> {
    const raw = await this.deps.kv.get(resultKey(id));
    return raw ? (JSON.parse(raw) as StoredResult) : null;
  }

  private async searchOne(
    c: IndexerConfig,
    q: string,
    type: SearchType,
  ): Promise<{ results: StoredResult[]; status: IndexerSearchStatus }> {
    const status: IndexerSearchStatus = {
      indexerId: c.id,
      name: c.name,
      ok: false,
      resultCount: 0,
      latencyMs: null,
      error: null,
    };

    if (this.state(c.id).pausedUntil > Date.now()) {
      status.error = "Paused after failing several times in a row. Retrying shortly.";
      return { results: [], status };
    }

    const started = performance.now();
    try {
      const raw = await this.adapterFor(c.type).search(
        { text: q, type, signal: AbortSignal.timeout(this.timeoutMs) },
        this.connectionFor(c),
      );
      status.latencyMs = Math.round(performance.now() - started);
      status.ok = true;
      status.resultCount = raw.length;
      this.recordSuccess(c.id, status.latencyMs);
      return { results: raw.map((r) => this.toStored(c, r)), status };
    } catch (err) {
      status.error = err instanceof IndexerError ? err.message : "Unexpected error";
      if (!(err instanceof IndexerError)) this.deps.log.error({ err, indexer: c.name }, "indexer search failed");
      this.recordFailure(c.id, status.error);
      return { results: [], status };
    }
  }

  private toStored(c: IndexerConfig, r: RawResult): StoredResult {
    return {
      id: sha256(`${c.id}\0${r.guid}`).slice(0, 24),
      indexerId: c.id,
      guid: r.guid,
      title: r.title,
      sizeBytes: r.sizeBytes,
      seeders: r.seeders,
      leechers: r.leechers,
      indexerName: r.sourceName ?? c.name,
      publishedAt: r.publishedAt ?? null,
      quality: parseQuality(r.title),
      infoHash: r.infoHash ?? null,
      magnetUri: r.magnetUri ?? null,
      downloadUrl: r.downloadUrl ?? null,
    };
  }
}
