import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { createPrismaClient, type PrismaClient } from "@hivelive/db";
import { LibraryFolder, type JobBackend, type KeyValueStore } from "@hivelive/runtime";
import { createTestRuntime, testDatabaseUrl } from "@hivelive/runtime/testing";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { buildApp, type AppDeps } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { hashPassword } from "../src/lib/password.js";

/** Fixed key so tests don't depend on the developer's .env. Never used outside tests. */
const TEST_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");

export interface TestContext {
  app: FastifyInstance;
  prisma: PrismaClient;
  /** In the test database (Postgres, or PGlite with HIVELIVE_TEST_RUNTIME=lite). */
  kv: KeyValueStore;
  jobs: JobBackend;
  reset(): Promise<void>;
  /** Creates a user and returns a session cookie for them. */
  signIn(role: "ADMIN" | "MEMBER", username?: string): Promise<{ hl_session: string }>;
  close(): Promise<void>;
}

export async function createTestContext(
  options: Pick<AppDeps, "indexerOptions" | "onRoute"> & {
    mediaRoot?: string;
    env?: Record<string, string>;
    /** A shared torrent engine and built-in client, as one-process HiveLive has (the test closes the engine). */
    torrents?: (prisma: PrismaClient) => AppDeps["torrents"];
  } = {},
): Promise<TestContext> {
  loadWorkspaceEnv();
  const config = loadConfig({
    ...process.env,
    NODE_ENV: "test",
    DATABASE_URL: testDatabaseUrl(),
    HIVELIVE_MASTER_KEY: TEST_MASTER_KEY,
    // The default folder, not MEDIA_ROOT (even if .env sets it): Settings can change it. Pass MEDIA_ROOT in env
    // to fix it.
    MEDIA_ROOT: "",
    HIVELIVE_DEFAULT_MEDIA_ROOT: options.mediaRoot ?? join(tmpdir(), "hivelive-test-media"),
    CACHE_ROOT: join(tmpdir(), "hivelive-test-cache"),
    // Tests never reach GitHub; updates.test.ts turns this on against a mock.
    UPDATE_CHECK: "false",
    // A normal install: not the shared index, and not pointed at one, unless the test says so.
    P2P_INDEX_URL: "",
    P2P_INDEX_COORDINATOR: "false",
    ...options.env,
  });
  const prisma = createPrismaClient(config.databaseUrl);
  const { kv, jobs } = createTestRuntime(prisma);
  const libraryFolder = await LibraryFolder.load({
    prisma,
    kv,
    defaultPath: config.mediaRoot,
    lockedBy: config.mediaRootLocked ? "MEDIA_ROOT" : null,
  });
  const app = await buildApp({
    libraryFolder,
    config,
    prisma,
    kv,
    jobs,
    indexerOptions: options.indexerOptions,
    onRoute: options.onRoute,
    torrents: options.torrents?.(prisma),
  });

  return {
    app,
    prisma,
    kv,
    jobs,
    async reset() {
      await prisma.$executeRawUnsafe(
        'TRUNCATE TABLE "User", "IndexerConfig", "DownloadClientConfig", "LibraryItem", "MediaFile", "AppSetting", "BackgroundJob", "P2pEntry", "BuiltinTorrent" CASCADE',
      );
      await kv.flush();
      await libraryFolder.reload();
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
      await libraryFolder.close();
      await jobs.close();
      await kv.close();
      await prisma.$disconnect();
    },
  };
}
