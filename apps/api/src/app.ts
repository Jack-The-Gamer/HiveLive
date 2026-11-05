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
import { authRoutes } from "./routes/auth.js";
import { healthRoutes } from "./routes/health.js";

export interface AppDeps {
  config: Config;
  prisma: PrismaClient;
  redis: Redis;
}

/** Everything a route plugin can use, passed in as plugin options. */
export interface RouteDeps extends AppDeps {
  sessions: SessionStore;
  guards: ReturnType<typeof createAuthGuards>;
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
  const routeDeps: RouteDeps = { ...deps, sessions, guards: createAuthGuards(deps.prisma, sessions) };

  await app.register(healthRoutes, { ...routeDeps, prefix: API_PREFIX });
  await app.register(authRoutes, { ...routeDeps, prefix: `${API_PREFIX}/auth` });

  return app;
}
