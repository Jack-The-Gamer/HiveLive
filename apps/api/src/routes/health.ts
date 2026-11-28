import type { FastifyPluginAsync } from "fastify";
import type { HealthResponse } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

export const healthRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma }) => {
  app.get("/health", async (_req, reply) => {
    // Sessions, caches and jobs are in the database too, so it's the one thing to check.
    const database = await prisma.$queryRaw`SELECT 1`.then(() => true, () => false);
    const body: HealthResponse = { status: database ? "ok" : "degraded", checks: { database } };
    return reply.code(body.status === "ok" ? 200 : 503).send(body);
  });
};
