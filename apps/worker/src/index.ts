import { Queue, Worker, type Processor } from "bullmq";
import { Redis } from "ioredis";
import { createPrismaClient } from "@hivelive/db";
import {
  AniListClient,
  createEnricher,
  createEpisodeSync,
  createSubtitleService,
  providerUrls,
  tmdbFromSettings,
} from "@hivelive/metadata-adapters";
import { QUEUES, type CheckEpisodesJobData, type EnrichJobData, type ProbeJobData, type QueueName } from "@hivelive/shared";
import { loadWorkspaceEnv, resolveDataPath, resolveMediaRoot, SecretBox } from "@hivelive/shared/node";
import { createDownloadSync } from "./download-sync.js";
import { enrichProcessor } from "./processors/enrich-metadata.js";
import { createOrganizer, type OrganizeJobData } from "./processors/organize-library.js";
import { createNotifier } from "./processors/notify.js";
import { PluginManager, prismaPluginStore } from "@hivelive/plugins";
import { createProber } from "./processors/probe-media.js";
import { processSystemJob } from "./processors/system.js";

loadWorkspaceEnv();
const { REDIS_URL, DATABASE_URL, HIVELIVE_MASTER_KEY } = process.env;
if (!REDIS_URL || !DATABASE_URL || !HIVELIVE_MASTER_KEY) {
  throw new Error("REDIS_URL, DATABASE_URL and HIVELIVE_MASTER_KEY must be set. Run `pnpm env:init` to create a .env file.");
}

// BullMQ workers need blocking connections that never give up retrying.
const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const redis = new Redis(REDIS_URL);
const prisma = createPrismaClient(DATABASE_URL);
const secrets = new SecretBox(Buffer.from(HIVELIVE_MASTER_KEY, "base64"));
const mediaRoot = resolveMediaRoot();

const urls = providerUrls();
const getTmdb = tmdbFromSettings(prisma, secrets);
const anilist = new AniListClient(urls.anilistApi, urls.anilistMinIntervalMs);
const enricher = createEnricher({ prisma, getTmdb, anilist });
const plugins = new PluginManager({
  dir: resolveDataPath(process.env.PLUGINS_DIR || "./data/plugins"),
  store: prismaPluginStore(prisma),
  allowLocalhost: process.env.WEBHOOK_ALLOW_LOCALHOST === "true",
  log: { info: (m) => console.log(m), warn: (m) => console.warn(m) },
});
const notifier = createNotifier({
  prisma,
  redis,
  secrets,
  sync: createEpisodeSync({ prisma, getTmdb, anilist }),
  publicUrl: process.env.HIVELIVE_PUBLIC_URL || undefined,
  allowLocalhostWebhooks: process.env.WEBHOOK_ALLOW_LOCALHOST === "true",
  plugins,
});
/** How often followed shows are checked for new episodes. */
const checkHours = Math.max(1, Number(process.env.NEW_EPISODE_CHECK_HOURS) || 6);
const subtitles = createSubtitleService({ prisma, secrets, mediaRoot, apiUrl: urls.openSubtitlesApi });
const enrichQueue = new Queue<EnrichJobData>(QUEUES.enrichMetadata, { connection });
const probeQueue = new Queue<ProbeJobData>(QUEUES.probeMedia, { connection });
const prober = createProber({ prisma, cacheRoot: resolveDataPath(process.env.CACHE_ROOT || "./data/cache") });

const organizer = createOrganizer({
  prisma,
  redis,
  mediaRoot,
  onFilesPlaced: async (ids) => {
    await probeQueue.addBulk(ids.map((mediaFileId) => ({ name: "probe", data: { mediaFileId }, opts: { removeOnComplete: 100, removeOnFail: 100 } })));
    await notifier.episodesAdded(ids).catch((err: Error) => console.warn(`New-episode notifications failed: ${err.message}`));
  },
  onOrganized: async (libraryItemId) => {
    await enrichQueue.add("enrich", { libraryItemId }, { removeOnComplete: 100, removeOnFail: 100 });
  },
});
const organizeQueue = new Queue<OrganizeJobData>(QUEUES.organizeLibrary, { connection });
const checkQueue = new Queue<CheckEpisodesJobData>(QUEUES.checkEpisodes, { connection });
// Repeats every few hours across restarts (upsert keeps one schedule, even with several workers).
await checkQueue.upsertJobScheduler(
  "followed-shows",
  { every: checkHours * 3_600_000 },
  { name: "check", data: {}, opts: { removeOnComplete: 50, removeOnFail: 50 } },
);

const processors: Partial<Record<QueueName, { processor: Processor; concurrency: number }>> = {
  [QUEUES.system]: { processor: processSystemJob, concurrency: 2 },
  // One at a time, so two downloads of the same show can't create duplicate library entries.
  [QUEUES.organizeLibrary]: { processor: organizer.processor, concurrency: 1 },
  // Providers are rate-limited anyway; one at a time keeps it simple.
  [QUEUES.enrichMetadata]: { processor: enrichProcessor(enricher, redis, subtitles), concurrency: 1 },
  // Probing is quick, but subtitle extraction reads whole files; two at a time.
  [QUEUES.probeMedia]: { processor: prober.processor, concurrency: 2 },
  // Uses the same rate-limited providers as enrichment.
  [QUEUES.checkEpisodes]: { processor: notifier.processor, concurrency: 1 },
};

const workers = Object.entries(processors).map(([queue, { processor, concurrency }]) => {
  const worker = new Worker(queue, processor, { connection, concurrency });
  worker.on("failed", (job, err) => console.error(`[${queue}] job ${job?.id} (${job?.name}) failed:`, err.message));
  return worker;
});

const downloadSync = createDownloadSync({
  prisma,
  redis,
  secrets,
  onCompleted: async (job) => {
    await organizeQueue.add("organize", { downloadJobId: job.id }, { removeOnComplete: 100, removeOnFail: 100 });
  },
});
downloadSync.start();

console.log(
  `HiveLive worker: queues ${Object.keys(processors).join(", ")}; library at ${mediaRoot}; syncing downloads every 2s; new episodes every ${checkHours}h`,
);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, finishing active jobs...`);
  downloadSync.stop();
  await Promise.all(workers.map((w) => w.close()));
  await plugins.close();
  await Promise.all([organizeQueue.close(), enrichQueue.close(), probeQueue.close(), checkQueue.close()]);
  await Promise.allSettled([connection.quit(), redis.quit(), prisma.$disconnect()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
