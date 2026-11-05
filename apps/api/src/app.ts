import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { Queue } from "bullmq";
import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { PrismaClient } from "@hivelive/db";
import { API_PREFIX, QUEUES } from "@hivelive/shared";
import { SecretBox } from "@hivelive/shared/node";
import { createAuthGuards } from "./auth/guard.js";
import { SessionStore } from "./auth/session-store.js";
import type { Config } from "./config.js";
import { registerErrorHandling } from "./lib/errors.js";
import { attachRealtime } from "./realtime.js";
import { authRoutes } from "./routes/auth.js";
import { downloadRoutes } from "./routes/downloads.js";
import { healthRoutes } from "./routes/health.js";
import { libraryRoutes, streamRoutes } from "./routes/library.js";
import { searchRoutes } from "./routes/search.js";
import { downloadClientSettingsRoutes } from "./routes/settings-download-client.js";
import { indexerSettingsRoutes } from "./routes/settings-indexers.js";
import { DownloadService } from "./services/download-service.js";
import { IndexerService, type IndexerServiceDeps } from "./services/indexer-service.js";
import { LibraryService } from "./services/library-service.js";

export interface AppDeps {
  config: Config;
  prisma: PrismaClient;
  redis: Redis;
  /** Test hook: swap indexer adapters or timeouts. */
  indexerOptions?: Pick<IndexerServiceDeps, "adapters" | "timeoutMs">;
}

/** Everything a route plugin can use, passed in as plugin options. */
export interface RouteDeps extends AppDeps {
  sessions: SessionStore;
  guards: ReturnType<typeof createAuthGuards>;
  secrets: SecretBox;
  indexers: IndexerService;
  downloads: DownloadService;
  library: LibraryService;
}

function loggerFor(env: Config["nodeEnv"]) {
  if (env === "test") return false;
  if (env === "development") return { transport: { target: "pino-pretty", options: { ignore: "pid,hostname" } } };
  return true;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: loggerFor(deps.config.nodeEnv) });

  registerErrorHandling(app);
  app.decorateRequest("user", null);

  await app.register(cookie);
  await app.register(rateLimit, {
    global: false, // opt-in per route
    redis: deps.redis,
    nameSpace: "hl:ratelimit:",
    errorResponseBuilder: (_req, ctx) => ({
      statusCode: 429,
      code: "RATE_LIMITED",
      message: `Too many attempts. Try again in ${ctx.after}.`,
    }),
  });

  const sessions = new SessionStore(deps.redis, deps.config.sessionTtlSeconds);
  const secrets = new SecretBox(deps.config.masterKey);
  const indexers = new IndexerService({
    prisma: deps.prisma,
    redis: deps.redis,
    secrets,
    log: app.log,
    ...deps.indexerOptions,
  });
  const organizeQueue = new Queue(QUEUES.organizeLibrary, { connection: deps.redis });
  app.addHook("onClose", () => organizeQueue.close());
  const downloads = new DownloadService({
    prisma: deps.prisma,
    redis: deps.redis,
    secrets,
    indexers,
    log: app.log,
    organizeQueue,
  });
  const library = new LibraryService({ prisma: deps.prisma, mediaRoot: deps.config.mediaRoot });
  const routeDeps: RouteDeps = {
    ...deps,
    sessions,
    guards: createAuthGuards(deps.prisma, sessions),
    secrets,
    indexers,
    downloads,
    library,
  };

  await app.register(healthRoutes, { ...routeDeps, prefix: API_PREFIX });
  await app.register(authRoutes, { ...routeDeps, prefix: `${API_PREFIX}/auth` });
  await app.register(searchRoutes, { ...routeDeps, prefix: `${API_PREFIX}/search` });
  await app.register(downloadRoutes, { ...routeDeps, prefix: `${API_PREFIX}/downloads` });
  await app.register(libraryRoutes, { ...routeDeps, prefix: `${API_PREFIX}/library` });
  await app.register(streamRoutes, { ...routeDeps, prefix: `${API_PREFIX}/stream` });
  await app.register(indexerSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/indexers` });
  await app.register(downloadClientSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/download-client` });

  await attachRealtime(app, { redis: deps.redis, sessions });

  return app;
}
