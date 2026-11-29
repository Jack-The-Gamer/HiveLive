import type { PrismaClient } from "@hivelive/db";
import {
  AniListClient,
  createEnricher,
  createEpisodeSync,
  createSubtitleService,
  providerUrls,
  tmdbFromSettings,
} from "@hivelive/metadata-adapters";
import { PluginManager, prismaPluginStore } from "@hivelive/plugins";
import { LibraryFolder, type JobBackend, type JobProcessor, type KeyValueStore } from "@hivelive/runtime";
import type { BuiltinClient } from "@hivelive/torrent-clients";
import { QUEUES, type CheckEpisodesJobData, type EnrichJobData, type P2pIndexJobData, type ProbeJobData, type QueueName } from "@hivelive/shared";
import { resolveDataPath, resolveMediaRoot, SecretBox } from "@hivelive/shared/node";
import { createDownloadSync } from "./download-sync.js";
import { enrichProcessor } from "./processors/enrich-metadata.js";
import { createNotifier } from "./processors/notify.js";
import { createOrganizer, type OrganizeJobData } from "./processors/organize-library.js";
import { createProber } from "./processors/probe-media.js";
import { processSystemJob } from "./processors/system.js";
import { P2pMesh } from "./p2p-mesh.js";
import { syncP2pIndex } from "./p2p-sync.js";

export interface WorkerDeps {
  prisma: PrismaClient;
  /** Where realtime events are published. */
  kv: KeyValueStore;
  jobs: JobBackend;
  masterKey: Buffer;
  env?: NodeJS.ProcessEnv;
  /** The built-in download client, when the API and worker share this process (its engine is closed by the caller). */
  builtin?: BuiltinClient | null;
  /** The library folder, when the API and worker share this process (the caller closes it). */
  libraryFolder?: LibraryFolder;
}

/**
 * Starts the worker's job handlers, the episode-check schedule and download syncing. Run on its own (index.ts) or
 * inside lite mode's single process. close() stops syncing and the plugins; the caller closes jobs, kv and prisma.
 */
export async function startWorker({ prisma, kv, jobs, masterKey, env = process.env, builtin = null, libraryFolder }: WorkerDeps) {
  const secrets = new SecretBox(masterKey);
  const ownsLibraryFolder = !libraryFolder;
  const library =
    libraryFolder ??
    (await LibraryFolder.load({ prisma, kv, defaultPath: resolveMediaRoot(env), lockedBy: env.MEDIA_ROOT ? "MEDIA_ROOT" : null }));
  const urls = providerUrls(env);
  const getTmdb = tmdbFromSettings(prisma, secrets);
  const anilist = new AniListClient(urls.anilistApi, urls.anilistMinIntervalMs);
  const enricher = createEnricher({ prisma, getTmdb, anilist });
  const plugins = new PluginManager({
    dir: resolveDataPath(env.PLUGINS_DIR || "./data/plugins"),
    store: prismaPluginStore(prisma),
    allowLocalhost: env.WEBHOOK_ALLOW_LOCALHOST === "true",
    log: { info: (m) => console.log(m), warn: (m) => console.warn(m) },
  });
  const notifier = createNotifier({
    prisma,
    events: kv,
    secrets,
    sync: createEpisodeSync({ prisma, getTmdb, anilist }),
    publicUrl: env.HIVELIVE_PUBLIC_URL || undefined,
    allowLocalhostWebhooks: env.WEBHOOK_ALLOW_LOCALHOST === "true",
    plugins,
  });
  /** How often followed shows are checked for new episodes. */
  const checkHours = Math.max(1, Number(env.NEW_EPISODE_CHECK_HOURS) || 6);
  const subtitles = createSubtitleService({ prisma, secrets, library, apiUrl: urls.openSubtitlesApi });
  const enrichQueue = jobs.queue<EnrichJobData>(QUEUES.enrichMetadata);
  const probeQueue = jobs.queue<ProbeJobData>(QUEUES.probeMedia);
  const organizeQueue = jobs.queue<OrganizeJobData>(QUEUES.organizeLibrary);
  const prober = createProber({ prisma, cacheRoot: resolveDataPath(env.CACHE_ROOT || "./data/cache") });

  const organizer = createOrganizer({
    prisma,
    events: kv,
    library,
    onFilesPlaced: async (ids) => {
      await probeQueue.addBulk(ids.map((mediaFileId) => ({ name: "probe", data: { mediaFileId } })));
      await notifier.episodesAdded(ids).catch((err: Error) => console.warn(`New-episode notifications failed: ${err.message}`));
    },
    onOrganized: async (libraryItemId) => {
      await enrichQueue.add("enrich", { libraryItemId });
    },
  });
  // Repeats every few hours across restarts (one schedule, however many workers).
  await jobs.schedule<CheckEpisodesJobData>(QUEUES.checkEpisodes, "followed-shows", checkHours * 3_600_000, {
    name: "check",
    data: {},
  });
  await jobs.schedule<P2pIndexJobData>(QUEUES.p2pIndex, "p2p-index", 15 * 60_000, {
    name: "sync",
    data: {},
  });
  await jobs.queue<P2pIndexJobData>(QUEUES.p2pIndex).add("sync", {});

  const mesh = new P2pMesh({
    prisma,
    port: indexPort(env.P2P_INDEX_PORT),
    log: console,
  });
  const processors: Partial<Record<QueueName, { processor: JobProcessor<never>; concurrency: number }>> = {
    [QUEUES.system]: { processor: processSystemJob, concurrency: 2 },
    // One at a time, so two downloads of the same show can't create duplicate library entries.
    [QUEUES.organizeLibrary]: { processor: organizer.processor, concurrency: 1 },
    // Providers are rate-limited anyway; one at a time keeps it simple.
    [QUEUES.enrichMetadata]: { processor: enrichProcessor(enricher, kv, subtitles), concurrency: 1 },
    // Probing is quick, but subtitle extraction reads whole files; two at a time.
    [QUEUES.probeMedia]: { processor: prober.processor, concurrency: 2 },
    // Uses the same rate-limited providers as enrichment.
    [QUEUES.checkEpisodes]: { processor: notifier.processor, concurrency: 1 },
    [QUEUES.p2pIndex]: {
      processor: async () => syncP2pIndex({ prisma, secrets, kv, log: console, builtin, mesh }),
      concurrency: 1,
    },
  };
  for (const [queue, { processor, concurrency }] of Object.entries(processors)) {
    jobs.work(queue, processor, {
      concurrency,
      onFailed: (job, err) => console.error(`[${queue}] job ${job.id} (${job.name}) failed:`, err.message),
    });
  }

  // The built-in client's saved speed limits apply from the start (seeding uploads even with nothing to sync).
  if (builtin) {
    const config = await prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
    if (config?.type === "builtin") builtin.configure({ downloadLimitKib: config.downloadLimitKib, uploadLimitKib: config.uploadLimitKib });
  }
  const downloadSync = createDownloadSync({
    prisma,
    events: kv,
    secrets,
    builtin,
    onCompleted: async (job) => {
      await organizeQueue.add("organize", { downloadJobId: job.id });
    },
  });
  downloadSync.start();

  console.log(
    `HiveLive worker: queues ${Object.keys(processors).join(", ")}; library at ${library.current()}; syncing downloads every 2s; new episodes every ${checkHours}h; P2P index every 15m`,
  );

  return {
    async close() {
      downloadSync.stop();
      await mesh.close();
      await jobs.close();
      await plugins.close();
      if (ownsLibraryFolder) await library.close();
    },
  };
}

/** `P2P_INDEX_PORT`: a fixed port to forward, or 0 (the default) for a free one. */
function indexPort(raw: string | undefined): number {
  if (!raw) return 0;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 0;
}
