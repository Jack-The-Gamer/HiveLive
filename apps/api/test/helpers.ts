import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { createPrismaClient, type PrismaClient } from "@hivelive/db";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { buildApp, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/lib/password.js";

/** Redis logical DB reserved for tests, so dev sessions are untouched. */
const TEST_REDIS_DB = 15;
/** Fixed key so tests don't depend on the developer's .env. Never used outside tests. */
const TEST_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");

export interface TestContext {
  app: FastifyInstance;
  prisma: PrismaClient;
  redis: Redis;
  reset(): Promise<void>;
  /** Creates a user and returns a session cookie for them. */
  signIn(role: "ADMIN" | "MEMBER", username?: string): Promise<{ hl_session: string }>;
  close(): Promise<void>;
}

export async function createTestContext(
  options: Pick<AppDeps, "indexerOptions"> & { mediaRoot?: string; env?: Record<string, string> } = {},
): Promise<TestContext> {
  loadWorkspaceEnv();
  const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  redisUrl.pathname = `/${TEST_REDIS_DB}`;

  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: process.env.DATABASE_URL_TEST,
    REDIS_URL: redisUrl.toString(),
    HIVELIVE_MASTER_KEY: TEST_MASTER_KEY,
    MEDIA_ROOT: options.mediaRoot ?? join(tmpdir(), "hivelive-test-media"),
    CACHE_ROOT: join(tmpdir(), "hivelive-test-cache"),
    ...options.env,
  });
  const prisma = createPrismaClient(config.databaseUrl);
  const redis = new Redis(config.redisUrl);
  const app = await buildApp({ config, prisma, redis, indexerOptions: options.indexerOptions });

  return {
    app,
    prisma,
    redis,
    async reset() {
      await prisma.$executeRawUnsafe(
        'TRUNCATE TABLE "User", "IndexerConfig", "DownloadClientConfig", "LibraryItem", "MediaFile", "AppSetting" CASCADE',
      );
      await redis.flushdb();
    },
    async signIn(role, username = role.toLowerCase()) {
      const password = "test-password-123";
      await prisma.user.create({ data: { username, role, passwordHash: await hashPassword(password) } });
      const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username, password } });
      const cookie = res.cookies.find((c) => c.name === "hl_session");
      if (!cookie) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`);
      return { hl_session: cookie.value };
    },
    async close() {
      await app.close();
      await prisma.$disconnect();
      await redis.quit();
    },
  };
}
