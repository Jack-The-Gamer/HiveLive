import type { FastifyPluginAsync } from "fastify";
import { p2pAnnounceSchema, p2pSearchParamsSchema, p2pSettingsUpdateSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";
import { limit } from "../lib/rate-limits.js";

/**
 * The shared P2P index (blueprint addendum 1).
 * Settings are admin-only. Announce and search are registered only on the install that keeps the index
 * (`P2P_INDEX_COORDINATOR`). Any HiveLive may call them; they are not a private network.
 */
export const p2pSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { p2p, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);
  app.get("/", () => p2p.view());
  app.put("/", (req) => p2p.update(p2pSettingsUpdateSchema.parse(req.body)));
  app.post("/sync", async () => {
    await p2p.enqueue();
    return { queued: true };
  });
};

export const p2pCoordinatorRoutes: FastifyPluginAsync<RouteDeps> = async (app, { p2p }) => {
  app.post("/announce", { ...limit("p2pAnnounce"), bodyLimit: 2_000_000 }, async (req, reply) => {
    await p2p.ingest(p2pAnnounceSchema.parse(req.body));
    return reply.code(204).send();
  });

  app.get("/search", limit("p2pSearch"), async (req) => {
    const query = p2pSearchParamsSchema.parse(req.query);
    return { results: await p2p.searchLocal(query.q, query.type) };
  });
};
