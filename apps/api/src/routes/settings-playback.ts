import type { FastifyPluginAsync } from "fastify";
import type { RouteDeps } from "../app.js";

/** Admin: GET /settings/playback, FFmpeg and the encoder video conversions use (HW_ACCEL). Read-only. */
export const playbackSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { playback, guards }) => {
  app.get("/", { preHandler: guards.requireAdmin }, () => playback.settings());
};
