import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { PrismaClient } from "@hivelive/db";
import { API_PREFIX } from "@hivelive/shared";
import { createAuthGuards } from "./auth/guard.js";
import { SessionStore } from "./auth/session-store.js";
import type { Config } from "./config.js";
import { registerErrorHandling } from "./lib/errors.js";
import { SecretBox } from "./lib/secret-box.js";
import { authRoutes } from "./routes/auth.js";
import { healthRoutes } from "./routes/health.js";
import { searchRoutes } from "./routes/search.js";
import { indexerSettingsRoutes } from "./routes/settings-indexers.js";
import { IndexerService, type IndexerServiceDeps } from "./services/indexer-service.js";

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
  const routeDeps: RouteDeps = {
    ...deps,
    sessions,
    guards: createAuthGuards(deps.prisma, sessions),
    secrets,
    indexers,
  };

  await app.register(healthRoutes, { ...routeDeps, prefix: API_PREFIX });
  await app.register(authRoutes, { ...routeDeps, prefix: `${API_PREFIX}/auth` });
  await app.register(searchRoutes, { ...routeDeps, prefix: `${API_PREFIX}/search` });
  await app.register(indexerSettingsRoutes, { ...routeDeps, prefix: `${API_PREFIX}/settings/indexers` });

  return app;
}
