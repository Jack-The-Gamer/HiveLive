import type { FastifyPluginAsync } from "fastify";
import type { RouteDeps } from "../app.js";

export const discoverRoutes: FastifyPluginAsync<RouteDeps> = async (app, { discover, guards }) => {
  app.get("/", { preHandler: guards.requireAuth }, () => discover.get());
};
