import type { FastifyPluginAsync } from "fastify";
import { addDownloadSchema, removeDownloadQuerySchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

type IdParams = { Params: { id: string } };

/** Downloads are shared by the household: every signed-in user sees and manages all of them. */
export const downloadRoutes: FastifyPluginAsync<RouteDeps> = async (app, { downloads, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.get("/", () => downloads.list());

  /** Lets members know whether the Download button can work, without exposing settings. */
  app.get("/client-status", async () => ({ configured: (await downloads.getConfig()) !== null }));

  app.post("/", async (req, reply) => {
    const { resultId } = addDownloadSchema.parse(req.body);
    return reply.code(201).send(await downloads.add(req.user!.id, resultId));
  });

  app.post<IdParams>("/:id/pause", (req) => downloads.pause(req.params.id));
  app.post<IdParams>("/:id/resume", (req) => downloads.resume(req.params.id));
  app.post<IdParams>("/:id/organize", (req) => downloads.organize(req.params.id));

  app.delete<IdParams>("/:id", async (req, reply) => {
    const { deleteFiles } = removeDownloadQuerySchema.parse(req.query);
    await downloads.remove(req.params.id, deleteFiles);
    return reply.code(204).send();
  });
};
