import type { FastifyPluginAsync } from "fastify";
import { downloadClientInputSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

/** Admin-only. One download client per server for now. The password is write-only. */
export const downloadClientSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { downloads, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  app.get("/", async () => {
    const config = await downloads.getConfig();
    return { client: config ? downloads.toClientView(config) : null };
  });

  app.put("/", async (req) => ({ client: await downloads.saveConfig(downloadClientInputSchema.parse(req.body)) }));

  app.delete("/", async (_req, reply) => {
    await downloads.deleteConfig();
    return reply.code(204).send();
  });

  app.post("/test", (req) => downloads.testConfig(downloadClientInputSchema.parse(req.body)));
};
