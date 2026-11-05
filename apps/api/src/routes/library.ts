import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyPluginAsync } from "fastify";
import {
  applyMatchSchema,
  capsQuerySchema,
  parseCaps,
  deleteLibraryItemQuerySchema,
  libraryQuerySchema,
  matchSearchQuerySchema,
} from "@hivelive/shared";
import { publishEvent } from "@hivelive/shared/node";
import { HttpError } from "../lib/errors.js";
import { mimeFor, parseRange } from "../lib/range.js";
import type { RouteDeps } from "../app.js";

type IdParams = { Params: { id: string } };

export const libraryRoutes: FastifyPluginAsync<RouteDeps> = async (app, { library, metadata, guards, redis }) => {
  app.get("/", { preHandler: guards.requireAuth }, (req) => library.list(req.user!.id, libraryQuerySchema.parse(req.query)));

  app.get<IdParams>("/:id", { preHandler: guards.requireAuth }, (req) => library.detail(req.params.id, req.user!.id));

  app.delete<IdParams>("/:id", { preHandler: guards.requireAdmin }, async (req, reply) => {
    const { deleteFiles } = deleteLibraryItemQuerySchema.parse(req.query);
    await library.remove(req.params.id, deleteFiles);
    return reply.code(204).send();
  });

  // With ?mse=…&mp4=…&webm=…&hls= (the browser's codecs), the answer includes how to play the file.
  app.get<IdParams>("/files/:id/playback", { preHandler: guards.requireAuth }, (req) => {
    const q = req.query as Record<string, string | undefined>;
    const caps = q.mse !== undefined || q.mp4 !== undefined ? parseCaps(capsQuerySchema.parse(q)) : undefined;
    return library.playback(req.params.id, req.user!.id, caps);
  });

  // ---- metadata (admin) ----

  /** Candidates for "Fix match". Optional q/year override the item's own title/year. */
  app.get<IdParams>("/:id/match", { preHandler: guards.requireAdmin }, (req) =>
    metadata.search(req.params.id, matchSearchQuerySchema.parse(req.query)),
  );

  app.post<IdParams>("/:id/match", { preHandler: guards.requireAdmin }, async (req) => {
    const { provider, externalId } = applyMatchSchema.parse(req.body);
    await metadata.apply(req.params.id, provider, externalId);
    await publishEvent(redis, { type: "library:updated", libraryItemId: req.params.id });
    return library.detail(req.params.id, req.user!.id);
  });

  app.post<IdParams>("/:id/refresh", { preHandler: guards.requireAdmin }, async (req, reply) => {
    await metadata.refresh(req.params.id);
    return reply.code(202).send({ queued: true });
  });
};

/** GET /stream/:id: byte-range streaming of a library file (blueprint §8.3, §17.3). */
export const streamRoutes: FastifyPluginAsync<RouteDeps> = async (app, { library, guards }) => {
  app.get<IdParams>("/:id", { preHandler: guards.requireAuth }, async (req, reply) => {
    const file = await library.servableFile(req.params.id);
    const info = await stat(file.path).catch(() => null);
    if (!info?.isFile()) throw new HttpError(410, "FILE_MISSING", "The file is no longer on disk");

    const size = info.size;
    reply
      .header("Accept-Ranges", "bytes")
      .header("Content-Type", mimeFor(file.container))
      .header("Cache-Control", "private, max-age=0");

    const range = parseRange(req.headers.range, size);
    if (range.kind === "unsatisfiable") {
      return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    }
    if (range.kind === "full") {
      return reply.header("Content-Length", size).send(createReadStream(file.path));
    }
    const { start, end } = range;
    return reply
      .code(206)
      .header("Content-Range", `bytes ${start}-${end}/${size}`)
      .header("Content-Length", end - start + 1)
      .send(createReadStream(file.path, { start, end }));
  });
};
