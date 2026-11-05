import { Worker, type Processor } from "bullmq";
import { Redis } from "ioredis";
import { createPrismaClient } from "@hivelive/db";
import { QUEUES, type QueueName } from "@hivelive/shared";
import { loadWorkspaceEnv, SecretBox } from "@hivelive/shared/node";
import { createDownloadSync } from "./download-sync.js";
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

// Queues are added here as their processors land (organize-library, enrich-metadata, ...).
const processors: Partial<Record<QueueName, Processor>> = {
  [QUEUES.system]: processSystemJob,
};

const workers = Object.entries(processors).map(([queue, processor]) => {
  const worker = new Worker(queue, processor, { connection, concurrency: 2 });
  worker.on("failed", (job, err) => console.error(`[${queue}] job ${job?.id} (${job?.name}) failed:`, err.message));
  return worker;
});

const downloadSync = createDownloadSync({ prisma, redis, secrets });
downloadSync.start();

console.log(`HiveLive worker listening on queues: ${Object.keys(processors).join(", ")}; syncing downloads every 2s`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, finishing active jobs...`);
  downloadSync.stop();
  await Promise.all(workers.map((w) => w.close()));
  await Promise.allSettled([connection.quit(), redis.quit(), prisma.$disconnect()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
