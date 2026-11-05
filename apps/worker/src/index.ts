import { createPrismaClient } from "@hivelive/db";
import { BullJobs, RedisStore } from "@hivelive/runtime";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { startWorker } from "./start.js";

loadWorkspaceEnv();
const { REDIS_URL, DATABASE_URL, HIVELIVE_MASTER_KEY } = process.env;
if (!REDIS_URL || !DATABASE_URL || !HIVELIVE_MASTER_KEY) {
  throw new Error("REDIS_URL, DATABASE_URL and HIVELIVE_MASTER_KEY must be set. Run `pnpm env:init` to create a .env file.");
}

const prisma = createPrismaClient(DATABASE_URL);
const kv = new RedisStore(REDIS_URL);
const jobs = new BullJobs(REDIS_URL);
const worker = await startWorker({ prisma, kv, jobs, masterKey: Buffer.from(HIVELIVE_MASTER_KEY, "base64") });

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`${signal} received, finishing active jobs...`);
  await worker.close();
  await Promise.allSettled([kv.close(), prisma.$disconnect()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
