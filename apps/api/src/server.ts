import { createPrismaClient } from "@hivelive/db";
import { BullJobs, RedisStore } from "@hivelive/runtime";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

loadWorkspaceEnv();
const config = loadConfig();
if (!config.redisUrl) {
  throw new Error("REDIS_URL must be set (the API and worker talk through Redis). To run without Redis, use lite mode: `pnpm lite`.");
}

const prisma = createPrismaClient(config.databaseUrl);
const kv = new RedisStore(config.redisUrl);
const jobs = new BullJobs(config.redisUrl);
const app = await buildApp({ config, prisma, kv, jobs });

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await Promise.allSettled([jobs.close(), kv.close(), prisma.$disconnect()]);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
