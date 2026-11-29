import type { FastifyPluginAsync } from "fastify";
import { addDownloadSchema, removeDownloadQuerySchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";
import { limit } from "../lib/rate-limits.js";

type IdParams = { Params: { id: string } };

/**
 * Downloads are shared by the household: every signed-in user sees all of them. Pausing, resuming, organizing
 * and removing are for the person who added the download, or an admin.
 */
export const downloadRoutes: FastifyPluginAsync<RouteDeps> = async (app, { downloads, network, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.get("/", () => downloads.list());

  /** Lets members know whether the Download button can work, without exposing settings. */
  app.get("/client-status", async () => ({ configured: await downloads.hasClient(), paused: await network.pauseNotice() }));

  app.post("/", limit("addDownload"), async (req, reply) => {
    const { resultId } = addDownloadSchema.parse(req.body);
    return reply.code(201).send(await downloads.add(req.user!.id, resultId));
  });

  app.post<IdParams>("/:id/pause", (req) => downloads.pause(req.params.id, req.user!));
  app.post<IdParams>("/:id/resume", (req) => downloads.resume(req.params.id, req.user!));
  app.post<IdParams>("/:id/organize", (req) => downloads.organize(req.params.id, req.user!));

  app.delete<IdParams>("/:id", async (req, reply) => {
    const { deleteFiles } = removeDownloadQuerySchema.parse(req.query);
    await downloads.remove(req.params.id, deleteFiles, req.user!);
    return reply.code(204).send();
  });
};
