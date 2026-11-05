import { Queue, Worker, type Processor } from "bullmq";
import { Redis } from "ioredis";
import { createPrismaClient } from "@hivelive/db";
import {
  AniListClient,
  createEnricher,
  createSubtitleService,
  providerUrls,
  tmdbFromSettings,
} from "@hivelive/metadata-adapters";
import { QUEUES, type EnrichJobData, type ProbeJobData, type QueueName } from "@hivelive/shared";
import { loadWorkspaceEnv, resolveDataPath, resolveMediaRoot, SecretBox } from "@hivelive/shared/node";
import { createDownloadSync } from "./download-sync.js";
import { enrichProcessor } from "./processors/enrich-metadata.js";
import { createOrganizer, type OrganizeJobData } from "./processors/organize-library.js";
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
const enricher = createEnricher({
  prisma,
  getTmdb: tmdbFromSettings(prisma, secrets),
  anilist: new AniListClient(urls.anilistApi, urls.anilistMinIntervalMs),
});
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
  },
  onOrganized: async (libraryItemId) => {
    await enrichQueue.add("enrich", { libraryItemId }, { removeOnComplete: 100, removeOnFail: 100 });
  },
});
const organizeQueue = new Queue<OrganizeJobData>(QUEUES.organizeLibrary, { connection });

const processors: Partial<Record<QueueName, { processor: Processor; concurrency: number }>> = {
  [QUEUES.system]: { processor: processSystemJob, concurrency: 2 },
  // One at a time, so two downloads of the same show can't create duplicate library entries.
  [QUEUES.organizeLibrary]: { processor: organizer.processor, concurrency: 1 },
  // Providers are rate-limited anyway; one at a time keeps it simple.
  [QUEUES.enrichMetadata]: { processor: enrichProcessor(enricher, redis, subtitles), concurrency: 1 },
  // Probing is quick, but subtitle extraction reads whole files; two at a time.
  [QUEUES.probeMedia]: { processor: prober.processor, concurrency: 2 },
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

console.log(`HiveLive worker: queues ${Object.keys(processors).join(", ")}; library at ${mediaRoot}; syncing downloads every 2s`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, finishing active jobs...`);
  downloadSync.stop();
  await Promise.all(workers.map((w) => w.close()));
  await Promise.all([organizeQueue.close(), enrichQueue.close(), probeQueue.close()]);
  await Promise.allSettled([connection.quit(), redis.quit(), prisma.$disconnect()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
