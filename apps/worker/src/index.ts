import { Worker, type Processor } from "bullmq";
import { Redis } from "ioredis";
import { QUEUES, type QueueName } from "@hivelive/shared";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { processSystemJob } from "./processors/system.js";

loadWorkspaceEnv();
const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL is not set. Run `pnpm env:init` to create a .env file.");

// BullMQ workers need blocking connections that never give up retrying.
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });

// Queues are added here as their processors land (organize-library, enrich-metadata, ...).
const processors: Partial<Record<QueueName, Processor>> = {
  [QUEUES.system]: processSystemJob,
};

const workers = Object.entries(processors).map(([queue, processor]) => {
  const worker = new Worker(queue, processor, { connection, concurrency: 2 });
  worker.on("failed", (job, err) => console.error(`[${queue}] job ${job?.id} (${job?.name}) failed:`, err.message));
  return worker;
});

console.log(`HiveLive worker listening on queues: ${Object.keys(processors).join(", ")}`);

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, finishing active jobs...`);
  await Promise.all(workers.map((w) => w.close()));
  await connection.quit();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
