import { createHash } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { PrismaClient } from "@hivelive/db";
import { loadP2pConfig, replacePeerEntries, saveP2pSettings, searchP2pEntries } from "@hivelive/db";
import type { JobBackend, KeyValueStore } from "@hivelive/runtime";
import {
  magnetFor,
  P2P_INDEX_NAME,
  p2pActive,
  QUEUES,
  SEARCH_CACHE_GENERATION_KEY,
  type IndexerSearchStatus,
  type P2pAnnounce,
  type P2pEntryDraft,
  type P2pHit,
  type P2pIndexEndpoint,
  type P2pIndexJobData,
  type P2pIndexSettingsView,
  type P2pSettingsUpdate,
  type P2pStoredSettings,
  type P2pStoredStatus,
  type SearchType,
} from "@hivelive/shared";
import { P2pIndexError, sealP2pEntry, searchIndex } from "@hivelive/shared/node";
import type { StoredResult } from "./indexer-service.js";

export interface P2pIndexServiceDeps {
  prisma: PrismaClient;
  kv: KeyValueStore;
  jobs: JobBackend;
  log: FastifyBaseLogger;
  /** The one index every opted-in HiveLive uses. */
  index: P2pIndexEndpoint;
}

/** Settings, search, and the coordinator endpoints for the P2P index (blueprint addendum 1). */
export class P2pIndexService {
  constructor(private readonly deps: P2pIndexServiceDeps) {}

  async view(): Promise<P2pIndexSettingsView> {
    const config = await this.config();
    return toView(config.settings, config.status, this.deps.index);
  }

  async update(input: P2pSettingsUpdate): Promise<P2pIndexSettingsView> {
    const { settings, status } = await this.config();

    let libraryItemIds = input.libraryItemIds ?? settings.libraryItemIds;
    if (input.libraryItemIds && input.libraryItemIds.length > 0) {
      const found = await this.deps.prisma.libraryItem.findMany({
        where: { id: { in: input.libraryItemIds } },
        select: { id: true },
      });
      const ok = new Set(found.map((row) => row.id));
      libraryItemIds = input.libraryItemIds.filter((id) => ok.has(id));
    }

    const next: P2pStoredSettings = {
      contribute: input.contribute ?? settings.contribute,
      paused: input.paused ?? settings.paused,
      scope: input.scope ?? settings.scope,
      libraryItemIds,
      peerId: settings.peerId,
    };

    await saveP2pSettings(this.deps.prisma, next);
    await this.deps.kv.incr(SEARCH_CACHE_GENERATION_KEY);
    await this.enqueue();
    return toView(next, status, this.deps.index);
  }

  async enqueue(): Promise<void> {
    await this.deps.jobs.queue<P2pIndexJobData>(QUEUES.p2pIndex).add("sync", {});
  }

  /** Other HiveLives replace their listings here. Metadata is re-hashed so a bad hash can't be stored. */
  async ingest(body: P2pAnnounce): Promise<void> {
    const entries = body.entries.map((entry) => {
      const { seeding, metadataHash: _ignored, ...draft } = entry;
      return { ...sealP2pEntry(draft as P2pEntryDraft), seeding };
    });
    await replacePeerEntries(this.deps.prisma, body.peerId, entries);
    await this.deps.kv.incr(SEARCH_CACHE_GENERATION_KEY);
  }

  /** This server's table only, for other HiveLive servers calling the coordinator. */
  async searchLocal(q: string, type: SearchType): Promise<P2pHit[]> {
    return searchP2pEntries(this.deps.prisma, q, type);
  }

  /** Results for the unified search. Null status when the index is fully off. */
  async search(q: string, type: SearchType): Promise<{ results: StoredResult[]; status: IndexerSearchStatus | null }> {
    const { settings } = await this.config();
    if (!p2pActive(settings)) return { results: [], status: null };

    const started = performance.now();
    const hits: P2pHit[] = [];
    let failure: string | null = null;
    const { index } = this.deps;

    if (index.coordinator) {
      try {
        hits.push(...(await searchP2pEntries(this.deps.prisma, q, type)));
      } catch (err) {
        failure = "Couldn't read the HiveLive index.";
        this.deps.log.error({ err }, "p2p index search failed");
      }
    } else if (index.url) {
      try {
        hits.push(...(await searchIndex(index.url, { q, type }, AbortSignal.timeout(8_000))));
      } catch (err) {
        failure = err instanceof P2pIndexError ? err.message : "The HiveLive index didn't answer.";
        if (!(err instanceof P2pIndexError)) this.deps.log.error({ err }, "p2p index search failed");
      }
    } else {
      failure = "This HiveLive doesn't have the shared index address.";
    }

    const merged = mergeHits(hits);
    return {
      results: merged.map(toStored),
      status: {
        indexerId: "p2p",
        name: P2P_INDEX_NAME,
        ok: failure === null || merged.length > 0,
        resultCount: merged.length,
        latencyMs: Math.round(performance.now() - started),
        error: failure !== null && merged.length === 0 ? failure : null,
      },
    };
  }

  private config() {
    return loadP2pConfig(this.deps.prisma);
  }
}

function toView(settings: P2pStoredSettings, status: P2pStoredStatus, index: P2pIndexEndpoint): P2pIndexSettingsView {
  return {
    contribute: settings.contribute,
    paused: settings.paused,
    scope: settings.scope,
    libraryItemIds: settings.libraryItemIds,
    peerId: settings.peerId,
    sharedIndex: index.coordinator || index.url !== null,
    lastSyncAt: status.lastSyncAt,
    lastError: status.lastError,
    publishedCount: status.publishedCount,
    seedingCount: status.seedingCount,
  };
}

function toStored(hit: P2pHit): StoredResult {
  return {
    id: createHash("sha256").update(`p2p\0${hit.infoHash}`).digest("hex").slice(0, 24),
    indexerId: "p2p",
    guid: hit.infoHash,
    title: hit.title,
    sizeBytes: hit.sizeBytes,
    seeders: hit.seeders,
    leechers: 0,
    indexerName: P2P_INDEX_NAME,
    publishedAt: null,
    quality: hit.quality,
    infoHash: hit.infoHash,
    magnetUri: magnetFor(hit.infoHash, hit.title),
    downloadUrl: null,
  };
}

function mergeHits(hits: P2pHit[]): P2pHit[] {
  const best = new Map<string, P2pHit>();
  for (const hit of hits) {
    const existing = best.get(hit.infoHash);
    if (!existing) best.set(hit.infoHash, hit);
    else best.set(hit.infoHash, { ...(hit.seeders >= existing.seeders ? hit : existing), seeders: Math.max(hit.seeders, existing.seeders) });
  }
  return [...best.values()];
}
