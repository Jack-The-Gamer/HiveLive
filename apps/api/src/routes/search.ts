import type { FastifyPluginAsync } from "fastify";
import { searchParamsSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";
import { limit } from "../lib/rate-limits.js";

export const searchRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma, indexers, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.get("/", limit("search"), async (req) => indexers.search(searchParamsSchema.parse(req.query)));

  /** Health/latency per enabled indexer (blueprint §7). Visible to all signed-in users. */
  app.get("/indexers/status", async () => {
    const configs = await prisma.indexerConfig.findMany({
      where: { enabled: true },
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
      select: { id: true, name: true },
    });
    return configs.map((c) => ({ id: c.id, name: c.name, health: indexers.healthOf(c.id) }));
  });
};
