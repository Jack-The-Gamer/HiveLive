import type { FastifyPluginAsync } from "fastify";
import { p2pSettingsUpdateSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

/** Admin controls for the people's library (blueprint addendum 1). Exchange with other HiveLives happens in the worker. */
export const p2pSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { p2p, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);
  app.get("/", () => p2p.view());
  app.put("/", (req) => p2p.update(p2pSettingsUpdateSchema.parse(req.body)));
  app.post("/sync", async () => {
    await p2p.enqueue();
    return { queued: true };
  });
};
