import { createHash, randomBytes } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { PrismaClient } from "@hivelive/db";
import { loadP2pConfig, replacePeerEntries, saveP2pSettings, searchP2pEntries } from "@hivelive/db";
import type { JobBackend, KeyValueStore } from "@hivelive/runtime";
import {
  magnetFor,
  P2P_INDEX_NAME,
  p2pActive,
  p2pTargets,
  QUEUES,
  SEARCH_CACHE_GENERATION_KEY,
  type IndexerSearchStatus,
  type P2pAnnounce,
  type P2pEntryDraft,
  type P2pHit,
  type P2pIndexJobData,
  type P2pIndexSettingsView,
  type P2pSettingsUpdate,
  type P2pStoredSettings,
  type P2pStoredStatus,
  type SearchType,
} from "@hivelive/shared";
import { networkKeysMatch, P2pIndexError, sealP2pEntry, searchCoordinator, type SecretBox } from "@hivelive/shared/node";
import type { StoredResult } from "./indexer-service.js";

export interface P2pIndexServiceDeps {
  prisma: PrismaClient;
  secrets: SecretBox;
  kv: KeyValueStore;
  jobs: JobBackend;
  log: FastifyBaseLogger;
}

/** Settings, search, and the coordinator endpoints for the P2P index (blueprint addendum 1). */
export class P2pIndexService {
  constructor(private readonly deps: P2pIndexServiceDeps) {}

  async view(): Promise<P2pIndexSettingsView> {
    const config = await this.config();
    return toView(config.settings, config.networkKey, config.status);
  }

  async update(input: P2pSettingsUpdate): Promise<P2pIndexSettingsView> {
    const { settings, networkKey, status } = await this.config();
    let nextKey = networkKey;
    if (input.regenerateKey) nextKey = randomBytes(32).toString("base64url");
    else if (input.networkKey) nextKey = input.networkKey;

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
      acceptRemote: input.acceptRemote ?? settings.acceptRemote,
      coordinatorUrl: input.coordinatorUrl === undefined ? settings.coordinatorUrl : input.coordinatorUrl || null,
      peerId: settings.peerId,
    };
    if (next.acceptRemote && !nextKey) nextKey = randomBytes(32).toString("base64url");

    await saveP2pSettings(this.deps.prisma, next, nextKey, (plain) => this.deps.secrets.encrypt(plain));
    await this.deps.kv.incr(SEARCH_CACHE_GENERATION_KEY);
    await this.enqueue();
    return toView(next, nextKey, status);
  }

  async enqueue(): Promise<void> {
    await this.deps.jobs.queue<P2pIndexJobData>(QUEUES.p2pIndex).add("sync", {}, { removeOnComplete: 20, removeOnFail: 20 });
  }

  /** True when `Authorization: Bearer` carries this server's network key. */
  async networkKeyMatches(authorization: string | undefined): Promise<boolean> {
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : "";
    if (!token) return false;
    const { networkKey } = await this.config();
    return networkKey !== null && networkKeysMatch(token, networkKey);
  }

  async acceptsRemote(): Promise<boolean> {
    return (await this.config()).settings.acceptRemote;
  }

  /** Other servers replace their listings here. Metadata is re-hashed so a bad hash can't be stored. */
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
    const { settings, networkKey } = await this.config();
    if (!p2pActive(settings)) return { results: [], status: null };

    const started = performance.now();
    const targets = p2pTargets(settings);
    const hits: P2pHit[] = [];
    let failure: string | null = null;

    if (targets.searchLocal) {
      try {
        hits.push(...(await searchP2pEntries(this.deps.prisma, q, type)));
      } catch (err) {
        failure = "Couldn't read the local index.";
        this.deps.log.error({ err }, "p2p index search failed");
      }
    }
    if (targets.searchRemote && settings.coordinatorUrl) {
      try {
        if (!networkKey) throw new P2pIndexError("Add the coordinator's network key in Settings → P2P index.");
        hits.push(...(await searchCoordinator(settings.coordinatorUrl, networkKey, { q, type }, AbortSignal.timeout(8_000))));
      } catch (err) {
        failure = err instanceof P2pIndexError ? err.message : "The coordinator didn't answer.";
        if (!(err instanceof P2pIndexError)) this.deps.log.error({ err }, "p2p coordinator search failed");
      }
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
    return loadP2pConfig(this.deps.prisma, (sealed) => this.deps.secrets.decrypt(sealed));
  }
}

function toView(settings: P2pStoredSettings, networkKey: string | null, status: P2pStoredStatus): P2pIndexSettingsView {
  return {
    contribute: settings.contribute,
    paused: settings.paused,
    scope: settings.scope,
    libraryItemIds: settings.libraryItemIds,
    acceptRemote: settings.acceptRemote,
    coordinatorUrl: settings.coordinatorUrl,
    peerId: settings.peerId,
    networkKey,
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
