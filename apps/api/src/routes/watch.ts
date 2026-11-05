import type { FastifyPluginAsync } from "fastify";
import { progressInputSchema, watchedInputSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

/**
 * Your watch tracking, under /watch (blueprint §7 Tracking):
 *   PUT    /files/:fileId/progress          { positionSecs, durationSecs? } (the player, every ~10 s)
 *   PUT    /items/:id/watched               { watched } a movie, or every episode of a show
 *   PUT    /items/:id/seasons/:n/watched    { watched }
 *   PUT    /episodes/:id/watched            { watched }
 *   GET    /continue-watching
 *   PUT    /favorites/:libraryItemId        add
 *   DELETE /favorites/:libraryItemId        remove
 */
export const watchRoutes: FastifyPluginAsync<RouteDeps> = async (app, { tracking, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.put<{ Params: { fileId: string } }>("/files/:fileId/progress", (req) =>
    tracking.saveProgress(req.user!.id, req.params.fileId, progressInputSchema.parse(req.body)),
  );

  app.put<{ Params: { id: string } }>("/items/:id/watched", async (req, reply) => {
    await tracking.setItemWatched(req.user!.id, req.params.id, watchedInputSchema.parse(req.body).watched);
    return reply.code(204).send();
  });

  app.put<{ Params: { id: string; n: string } }>("/items/:id/seasons/:n/watched", async (req, reply) => {
    const season = Number(req.params.n);
    if (!Number.isInteger(season) || season < 0) return reply.code(404).send();
    await tracking.setSeasonWatched(req.user!.id, req.params.id, season, watchedInputSchema.parse(req.body).watched);
    return reply.code(204).send();
  });

  app.put<{ Params: { id: string } }>("/episodes/:id/watched", async (req, reply) => {
    await tracking.setEpisodeWatched(req.user!.id, req.params.id, watchedInputSchema.parse(req.body).watched);
    return reply.code(204).send();
  });

  app.get("/continue-watching", (req) => tracking.continueWatching(req.user!.id));

  app.put<{ Params: { id: string } }>("/favorites/:id", async (req, reply) => {
    await tracking.setFavorite(req.user!.id, req.params.id, true);
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>("/favorites/:id", async (req, reply) => {
    await tracking.setFavorite(req.user!.id, req.params.id, false);
    return reply.code(204).send();
  });
};
