import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { createPrismaClient, type PrismaClient } from "@hivelive/db";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";

/** Redis logical DB reserved for tests, so dev sessions are untouched. */
const TEST_REDIS_DB = 15;

export interface TestContext {
  app: FastifyInstance;
  prisma: PrismaClient;
  redis: Redis;
  reset(): Promise<void>;
  close(): Promise<void>;
}

export async function createTestContext(): Promise<TestContext> {
  loadWorkspaceEnv();
  const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  redisUrl.pathname = `/${TEST_REDIS_DB}`;

  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: process.env.DATABASE_URL_TEST,
    REDIS_URL: redisUrl.toString(),
  });
  const prisma = createPrismaClient(config.databaseUrl);
  const redis = new Redis(config.redisUrl);
  const app = await buildApp({ config, prisma, redis });

  return {
    app,
    prisma,
    redis,
    async reset() {
      await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
      await redis.flushdb();
    },
    async close() {
      await app.close();
      await prisma.$disconnect();
      await redis.quit();
    },
  };
}
