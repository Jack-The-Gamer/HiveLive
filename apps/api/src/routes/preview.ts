import type { FastifyPluginAsync } from "fastify";
import {
  capsQuerySchema,
  createSessionSchema,
  parseCaps,
  previewFileSchema,
  previewSettingsSchema,
  startPreviewSchema,
  swarmCheckSchema,
} from "@hivelive/shared";
import type { RouteDeps } from "../app.js";
import { limit } from "../lib/rate-limits.js";

type IdParams = { Params: { id: string } };

/**
 * Preview streaming, under /stream/preview (blueprint §7/§8.1):
 *   GET    /support            is it turned on?
 *   POST   /                   { resultId } start watching a search result (returns at once; poll for state)
 *   GET    /:id                state, download stats and, once ready, how to play it (?mse=… caps)
 *   PUT    /:id/file           { fileIndex } watch another video in the torrent
 *   GET    /:id/file           the video, with byte ranges (direct play)
 *   POST   /:id/sessions       an FFmpeg (HLS) conversion of it
 *   POST   /:id/keep           "Add to library": hand the torrent to the download client
 *   DELETE /:id                stop and delete the partial download
 */
export const previewRoutes: FastifyPluginAsync<RouteDeps> = async (app, { previews, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.get("/support", () => previews.support());

  app.post("/", limit("startPreview"), async (req, reply) => {
    const body = startPreviewSchema.parse(req.body);
    return reply.code(201).send(await previews.start(req.user!.id, body));
  });

  app.post("/swarm", limit("swarmCheck"), async (req) => {
    const { infoHash } = swarmCheckSchema.parse(req.body);
    return previews.swarmPresent(infoHash);
  });

  app.get<IdParams>("/:id", (req) => {
    const q = req.query as Record<string, string | undefined>;
    const caps = q.mse !== undefined || q.mp4 !== undefined ? parseCaps(capsQuerySchema.parse(q)) : null;
    return previews.view(req.params.id, req.user!.id, caps);
  });

  app.put<IdParams>("/:id/file", (req) => {
    const { fileIndex } = previewFileSchema.parse(req.body);
    return previews.selectFile(req.params.id, req.user!.id, fileIndex);
  });

  app.get<IdParams>("/:id/file", async (req, reply) => {
    const r = await previews.respond(req.params.id, req.user!.id, req.headers.range, req.method === "HEAD");
    reply.code(r.status).headers({ ...r.headers, "Cache-Control": "private, no-store" });
    return reply.send(r.body ?? undefined);
  });

  app.post<IdParams>("/:id/sessions", limit("startConversion"), async (req, reply) => {
    const body = createSessionSchema.parse(req.body ?? {});
    const session = await previews.createStream(req.params.id, req.user!.id, parseCaps(body), {
      startSecs: body.startSecs,
      audioIndex: body.audioIndex ?? null,
    });
    return reply.code(201).send(session);
  });

  app.post<IdParams>("/:id/keep", (req) => previews.keep(req.params.id, req.user!.id));

  app.delete<IdParams>("/:id", async (req, reply) => {
    await previews.stop(req.params.id, req.user!.id);
    return reply.code(204).send();
  });
};

/** Admin-only: turn preview streaming on or off. */
export const previewSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { previews, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);
  app.get("/", () => previews.settings());
  app.put("/", (req) => previews.saveSettings(previewSettingsSchema.parse(req.body)));
};
