import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { p2pAnnounceSchema, p2pSearchParamsSchema, p2pSettingsUpdateSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";
import { HttpError } from "../lib/errors.js";
import { limit } from "../lib/rate-limits.js";

/**
 * The P2P index (blueprint addendum 1).
 * Settings are admin-only. Announce and search are for other HiveLive servers: they send the network key,
 * not a session. A missing key with no session is 401, so these stay off the public list. A session without
 * the key is refused with P2P_NETWORK_KEY (not the admin FORBIDDEN code).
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

export const p2pCoordinatorRoutes: FastifyPluginAsync<RouteDeps> = async (app, { p2p, guards }) => {
  async function allow(req: FastifyRequest): Promise<void> {
    if (await p2p.networkKeyMatches(req.headers.authorization)) return;
    const user = await guards.currentUser(req);
    if (!user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue");
    throw new HttpError(403, "P2P_NETWORK_KEY", "This index endpoint needs the P2P network key.");
  }

  app.post("/announce", { ...limit("p2pAnnounce"), bodyLimit: 2_000_000 }, async (req, reply) => {
    await allow(req);
    if (!(await p2p.acceptsRemote())) throw new HttpError(404, "NOT_FOUND", "This HiveLive isn't accepting other servers on the P2P index.");
    await p2p.ingest(p2pAnnounceSchema.parse(req.body));
    return reply.code(204).send();
  });

  app.get("/search", limit("p2pSearch"), async (req) => {
    await allow(req);
    if (!(await p2p.acceptsRemote())) throw new HttpError(404, "NOT_FOUND", "This HiveLive isn't accepting other servers on the P2P index.");
    const query = p2pSearchParamsSchema.parse(req.query);
    return { results: await p2p.searchLocal(query.q, query.type) };
  });
};
