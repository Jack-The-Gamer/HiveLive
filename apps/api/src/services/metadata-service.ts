import type { Queue } from "bullmq";
import type { PrismaClient } from "@hivelive/db";
import {
  AniListClient,
  createEnricher,
  MetadataError,
  NO_TMDB_KEY,
  TMDB_KEY_SETTING,
  TmdbClient,
  tmdbFromSettings,
  type Enricher,
  type providerUrls,
} from "@hivelive/metadata-adapters";
import type { EnrichJobData, MetadataCandidate, MetadataProvider, MetadataSettingsView } from "@hivelive/shared";
import type { SecretBox } from "@hivelive/shared/node";
import { HttpError } from "../lib/errors.js";
import { cachedImageUrl } from "./image-cache.js";

export interface MetadataServiceDeps {
  prisma: PrismaClient;
  secrets: SecretBox;
  providers: ReturnType<typeof providerUrls>;
  enrichQueue: Pick<Queue<EnrichJobData>, "add" | "addBulk">;
  log: { info(msg: string): void; warn(msg: string): void };
}

/** Maps provider failures to HTTP errors a user can act on. */
async function viaProvider<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!(err instanceof MetadataError)) throw err;
    if (err.message === NO_TMDB_KEY) throw new HttpError(409, "NO_TMDB_KEY", err.message);
    if (err.message === "That title isn't in the library") throw new HttpError(404, "NOT_FOUND", err.message);
    throw new HttpError(502, "METADATA_PROVIDER_ERROR", err.message);
  }
}

export class MetadataService {
  readonly enricher: Enricher;
  /** The TMDB client for the saved key, or null when none is configured. */
  readonly getTmdb: () => Promise<TmdbClient | null>;
  /** One shared client, so every caller respects AniList's rate limit. */
  readonly anilist: AniListClient;

  constructor(private readonly deps: MetadataServiceDeps) {
    this.getTmdb = tmdbFromSettings(deps.prisma, deps.secrets, deps.providers);
    this.anilist = new AniListClient(deps.providers.anilistApi, deps.providers.anilistMinIntervalMs);
    this.enricher = createEnricher({ prisma: deps.prisma, getTmdb: this.getTmdb, anilist: this.anilist, log: deps.log });
  }

  /** Changes whenever the TMDB key is added, replaced or removed (used to key caches). */
  async tmdbKeyVersion(): Promise<string> {
    const row = await this.deps.prisma.appSetting.findUnique({ where: { key: TMDB_KEY_SETTING }, select: { updatedAt: true } });
    return row ? String(row.updatedAt.getTime()) : "none";
  }

  private tmdbClient(apiKey: string): TmdbClient {
    return new TmdbClient({ apiKey, apiUrl: this.deps.providers.tmdbApi, imageUrl: this.deps.providers.tmdbImages });
  }

  async settings(): Promise<MetadataSettingsView> {
    const row = await this.deps.prisma.appSetting.findUnique({ where: { key: TMDB_KEY_SETTING } });
    return { tmdb: { configured: Boolean(row?.valueEnc) }, anilist: { configured: true } };
  }

  async testTmdbKey(apiKey: string): Promise<void> {
    try {
      await this.tmdbClient(apiKey).test();
    } catch (err) {
      if (err instanceof MetadataError) throw new HttpError(400, "TMDB_KEY_INVALID", err.message);
      throw err;
    }
  }

  /** Saves a working key, then re-queues every title that isn't matched yet. */
  async saveTmdbKey(apiKey: string): Promise<{ queued: number }> {
    await this.testTmdbKey(apiKey);
    const valueEnc = this.deps.secrets.encrypt(apiKey);
    await this.deps.prisma.appSetting.upsert({
      where: { key: TMDB_KEY_SETTING },
      create: { key: TMDB_KEY_SETTING, valueEnc },
      update: { valueEnc },
    });
    const pending = await this.deps.prisma.libraryItem.findMany({
      where: { matchStatus: { not: "MATCHED" }, type: { in: ["MOVIE", "TV"] } },
      select: { id: true },
    });
    if (pending.length) {
      await this.deps.enrichQueue.addBulk(
        pending.map((i) => ({ name: "enrich", data: { libraryItemId: i.id }, opts: { removeOnComplete: 100, removeOnFail: 100 } })),
      );
    }
    return { queued: pending.length };
  }

  async removeTmdbKey(): Promise<void> {
    await this.deps.prisma.appSetting.deleteMany({ where: { key: TMDB_KEY_SETTING } });
  }

  async search(itemId: string, query: { q?: string; year?: number }): Promise<MetadataCandidate[]> {
    const candidates = await viaProvider(() => this.enricher.search(itemId, query));
    return candidates.map((c) => ({ ...c, posterUrl: cachedImageUrl(c.posterUrl) }));
  }

  apply(itemId: string, provider: MetadataProvider, externalId: string): Promise<void> {
    return viaProvider(() => this.enricher.apply(itemId, provider, externalId));
  }

  async refresh(itemId: string): Promise<void> {
    const exists = await this.deps.prisma.libraryItem.count({ where: { id: itemId } });
    if (!exists) throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");
    await this.deps.enrichQueue.add("enrich", { libraryItemId: itemId }, { removeOnComplete: 100, removeOnFail: 100 });
  }
}
