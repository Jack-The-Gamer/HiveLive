import type { FastifyPluginAsync } from "fastify";
import type { HealthResponse } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

export const healthRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma, kv }) => {
  app.get("/health", async (_req, reply) => {
    const [database, redis] = await Promise.all([
      prisma.$queryRaw`SELECT 1`.then(() => true, () => false),
      // Lite mode has no Redis to check.
      kv.redis ? kv.ping() : undefined,
    ]);
    const body: HealthResponse = {
      status: database && redis !== false ? "ok" : "degraded",
      checks: { database, ...(redis === undefined ? {} : { redis }) },
    };
    return reply.code(body.status === "ok" ? 200 : 503).send(body);
  });
};
