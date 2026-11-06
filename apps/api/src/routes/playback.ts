import { createReadStream } from "node:fs";
import type { FastifyPluginAsync } from "fastify";
import { createSessionSchema, parseCaps } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import type { RouteDeps } from "../app.js";
import { limit } from "../lib/rate-limits.js";

/**
 * Converted (HLS) streams, under /stream:
 *   POST   /:fileId/sessions          start one (FFmpeg) for this browser's capabilities
 *   GET    /sessions/:id/:file        playlist, init segment, media segments
 *   DELETE /sessions/:id              stop it (the player calls this when it closes)
 */
export const playbackRoutes: FastifyPluginAsync<RouteDeps> = async (app, { library, playback, transcodes, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.post<{ Params: { fileId: string } }>("/:fileId/sessions", limit("startConversion"), async (req, reply) => {
    const body = createSessionSchema.parse(req.body ?? {});
    const support = await playback.support();
    if (!support.conversionAvailable) throw new HttpError(409, "CONVERSION_UNAVAILABLE", support.conversionUnavailableReason!);

    const file = await library.servableFile(req.params.fileId);
    const probe = await playback.probeOf(file);
    if (!probe) throw new HttpError(422, "UNREADABLE_FILE", "FFmpeg couldn't read this file");

    let decision = playback.decide(file, probe, parseCaps(body), body.audioIndex);
    // The player asks for a session when direct play isn't an option for it (or just failed): remux at minimum.
    if (decision.mode === "direct") {
      decision = { ...decision, mode: "remux", reasons: ["Playing through the converter"] };
    }
    const view = await transcodes.create({
      userId: req.user!.id,
      mediaFileId: file.id,
      path: file.path,
      probe,
      decision,
      startSecs: Math.min(body.startSecs, Math.max(0, (probe.durationSecs ?? Infinity) - 1)),
    });
    return reply.code(201).send(view);
  });

  app.get<{ Params: { id: string; name: string } }>("/sessions/:id/:name", async (req, reply) => {
    const f = await transcodes.file(req.params.id, req.params.name, req.user!.id);
    return reply
      .header("Content-Type", f.contentType)
      .header("Cache-Control", f.cacheable ? "private, max-age=3600" : "no-cache")
      .send(createReadStream(f.path));
  });

  app.delete<{ Params: { id: string } }>("/sessions/:id", async (req, reply) => {
    await transcodes.destroy(req.params.id, req.user!.id);
    return reply.code(204).send();
  });
};
