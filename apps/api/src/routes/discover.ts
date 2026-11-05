import type { FastifyPluginAsync } from "fastify";
import type { RouteDeps } from "../app.js";

/**
 * GET /discover              trending rows (nudged toward your genres) and the library's newest titles
 * GET /discover/recommended  your personal rows: "Because you watched X", "Because you like <genre>"
 */
export const discoverRoutes: FastifyPluginAsync<RouteDeps> = async (app, { discover, guards }) => {
  app.get("/", { preHandler: guards.requireAuth }, (req) => discover.get(req.user!.id));
  app.get("/recommended", { preHandler: guards.requireAuth }, (req) => discover.recommended(req.user!.id));
};
