import type { PrismaClient } from "@hivelive/db";
import { DbJobs } from "./db-jobs.js";
import { BullJobs, type JobBackend } from "./jobs.js";
import { MemoryStore, RedisStore, type KeyValueStore } from "./kv.js";

/** Redis logical DB reserved for tests, so dev sessions are untouched. */
const TEST_REDIS_DB = 15;

/**
 * Integration tests run against the normal setup (Postgres + Redis) by default, or lite mode's (PGlite + memory)
 * with HIVELIVE_TEST_RUNTIME=lite (`pnpm test:lite`).
 */
export const testRuntimeIsLite = () => process.env.HIVELIVE_TEST_RUNTIME === "lite";

export function testDatabaseUrl(): string | undefined {
  return testRuntimeIsLite() ? "pglite:memory" : process.env.DATABASE_URL_TEST;
}

export function testRedisUrl(): string {
  const url = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  url.pathname = `/${TEST_REDIS_DB}`;
  return url.toString();
}

export function createTestKv(): KeyValueStore {
  return testRuntimeIsLite() ? new MemoryStore() : new RedisStore(testRedisUrl());
}

/** Fast polling so tests don't wait on lite mode's job queue. */
export function createTestJobs(prisma: PrismaClient): JobBackend {
  return testRuntimeIsLite() ? new DbJobs(prisma, { pollMs: 50 }) : new BullJobs(testRedisUrl());
}
