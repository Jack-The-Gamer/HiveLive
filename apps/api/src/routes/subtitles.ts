import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyPluginAsync } from "fastify";
import {
  decodeSubtitle,
  subtitleDownloadSchema,
  subtitleSearchQuerySchema,
  subtitleSettingsInputSchema,
  toWebVtt,
  vttQuerySchema,
} from "@hivelive/shared";
import { isInside } from "@hivelive/shared/node";
import { HttpError } from "../lib/errors.js";
import { viaProvider } from "../lib/provider-errors.js";
import type { RouteDeps } from "../app.js";
import { limit } from "../lib/rate-limits.js";

type FileParams = { Params: { id: string } };

/** Subtitle files live next to videos, or (extracted embedded ones) in the cache. Nothing else is served. */
const servable = (path: string, { config, libraryFolder }: Pick<RouteDeps, "config" | "libraryFolder">) =>
  libraryFolder.rootOf(path) !== null || isInside(path, join(config.cacheRoot, "subtitles"));
type TrackParams = { Params: { id: string; trackId: string } };

/** /library/files/:id/subtitles…: list, search OpenSubtitles, download, remove. */
export const subtitleRoutes: FastifyPluginAsync<RouteDeps> = async (app, { subtitles, prisma, config, libraryFolder, guards }) => {
  app.get<FileParams>("/:id/subtitles", { preHandler: guards.requireAuth }, (req) => subtitles.tracks(req.params.id));

  // Searching and downloading are open to every signed-in user: it's what you do mid-movie.
  app.get<FileParams>("/:id/subtitles/search", { preHandler: guards.requireAuth, ...limit("subtitleProvider") }, (req) => {
    const { language } = subtitleSearchQuerySchema.parse(req.query);
    return viaProvider(() => subtitles.search(req.params.id, language?.split(",")));
  });

  app.post<FileParams>("/:id/subtitles", { preHandler: guards.requireAuth, ...limit("subtitleProvider") }, async (req, reply) => {
    const { fileId, language, hearingImpaired } = subtitleDownloadSchema.parse(req.body);
    const track = await viaProvider(() => subtitles.download(req.params.id, fileId, { language, hearingImpaired }));
    return reply.code(201).send(track);
  });

  app.delete<TrackParams>("/:id/subtitles/:trackId", { preHandler: guards.requireAdmin }, async (req, reply) => {
    const track = await prisma.subtitleTrack.findFirst({ where: { id: req.params.trackId, mediaFileId: req.params.id } });
    if (!track) throw new HttpError(404, "NOT_FOUND", "That subtitle track doesn't exist");
    if (servable(track.path, { config, libraryFolder })) {
      await unlink(track.path).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
      });
    }
    await prisma.subtitleTrack.delete({ where: { id: track.id } });
    return reply.code(204).send();
  });
};

/** GET /stream/:id/subtitles/:trackId?offset=ms: the track as WebVTT for <track>, optionally re-timed. */
export const subtitleStreamRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma, config, libraryFolder, guards }) => {
  app.get<TrackParams>("/:id/subtitles/:trackId", { preHandler: guards.requireAuth }, async (req, reply) => {
    const { offset } = vttQuerySchema.parse(req.query);
    const track = await prisma.subtitleTrack.findFirst({ where: { id: req.params.trackId, mediaFileId: req.params.id } });
    if (!track) throw new HttpError(404, "NOT_FOUND", "That subtitle track doesn't exist");
    if (!servable(track.path, { config, libraryFolder })) throw new HttpError(403, "OUTSIDE_LIBRARY", "That subtitle is outside the library folder");
    const bytes = await readFile(track.path).catch(() => null);
    if (!bytes) throw new HttpError(410, "FILE_MISSING", "The subtitle file is no longer on disk");
    return reply
      .header("Content-Type", "text/vtt; charset=utf-8")
      .header("Cache-Control", "private, max-age=300")
      .send(toWebVtt(decodeSubtitle(bytes), offset));
  });
};

/** Admin-only. The API key and password are write-only. */
export const subtitleSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { subtitles, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);
  app.get("/", () => subtitles.settings());
  app.put("/", (req) => viaProvider(() => subtitles.saveSettings(subtitleSettingsInputSchema.parse(req.body))));
  app.delete("/", async (_req, reply) => {
    await subtitles.removeSettings();
    return reply.code(204).send();
  });
};
