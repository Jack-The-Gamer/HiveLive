import type { FastifyPluginAsync } from "fastify";
import { metadataSettingsInputSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

/** Admin-only. The TMDB key is write-only: stored encrypted, never returned. */
export const metadataSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { metadata, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  app.get("/", () => metadata.settings());

  app.put("/", async (req) => {
    const { tmdbApiKey } = metadataSettingsInputSchema.parse(req.body);
    const { queued } = await metadata.saveTmdbKey(tmdbApiKey);
    return { ...(await metadata.settings()), queued };
  });

  app.delete("/", async (_req, reply) => {
    await metadata.removeTmdbKey();
    return reply.code(204).send();
  });

  app.post("/test", async (req) => {
    await metadata.testTmdbKey(metadataSettingsInputSchema.parse(req.body).tmdbApiKey);
    return { ok: true };
  });
};
