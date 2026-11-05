import { Redis } from "ioredis";
import { createPrismaClient } from "@hivelive/db";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

loadWorkspaceEnv();
const config = loadConfig();

const prisma = createPrismaClient(config.databaseUrl);
const redis = new Redis(config.redisUrl);
const app = await buildApp({ config, prisma, redis });

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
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
