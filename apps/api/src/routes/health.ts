import type { FastifyPluginAsync } from "fastify";
import type { HealthResponse } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

export const healthRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma, redis }) => {
  app.get("/health", async (_req, reply) => {
    const [database, redisOk] = await Promise.all([
      prisma.$queryRaw`SELECT 1`.then(() => true, () => false),
      redis.ping().then((r) => r === "PONG", () => false),
    ]);
    const body: HealthResponse = {
      status: database && redisOk ? "ok" : "degraded",
      checks: { database, redis: redisOk },
    };
    return reply.code(body.status === "ok" ? 200 : 503).send(body);
  });
};
