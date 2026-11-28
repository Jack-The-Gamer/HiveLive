import type { PrismaClient } from "@hivelive/db";
import { createRuntime, type Runtime } from "./index.js";

/**
 * Integration tests run against the Postgres test database by default, or PGlite in memory with
 * HIVELIVE_TEST_RUNTIME=lite (`pnpm test:lite`, no Docker needed). Everything else is the same code either way.
 */
export const testRuntimeIsLite = () => process.env.HIVELIVE_TEST_RUNTIME === "lite";

export function testDatabaseUrl(): string {
  if (testRuntimeIsLite()) return "pglite:memory";
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST is missing from .env (run `pnpm env:init`), or run `pnpm test:lite`.");
  return url;
}

/** The test database's runtime, with fast job polling so tests don't wait. */
export function createTestRuntime(prisma: PrismaClient): Runtime {
  return createRuntime(prisma, testDatabaseUrl(), { jobs: { pollMs: 50 } });
}
