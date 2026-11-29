import type { FastifyPluginAsync } from "fastify";
import { downloadClientInputSchema, torrentNetworkInputSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

/** Admin-only. One download client per server; with none saved, the built-in one is used. The password is write-only. */
export const downloadClientSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { downloads, network, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  app.get("/", () => downloads.settingsView());

  app.put("/", async (req) => ({ client: await downloads.saveConfig(downloadClientInputSchema.parse(req.body)) }));

  app.delete("/", async (_req, reply) => {
    await downloads.deleteConfig();
    return reply.code(204).send();
  });

  app.post("/test", (req) => downloads.testConfig(downloadClientInputSchema.parse(req.body)));

  // The connection torrent traffic may use (a VPN's), for the built-in client and streaming (addendum 3).
  app.get("/network", () => network.view());

  app.put("/network", (req) => network.save(torrentNetworkInputSchema.parse(req.body)));
};
