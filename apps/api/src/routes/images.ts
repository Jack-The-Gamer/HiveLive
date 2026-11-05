import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { RouteDeps } from "../app.js";

const querySchema = z.object({ u: z.string().min(1).max(2000) });

/** GET /images?u=<provider image URL>: cached artwork. Signed-in only, so it isn't an open proxy. */
export const imageRoutes: FastifyPluginAsync<RouteDeps> = async (app, { images, guards }) => {
  app.get("/", { preHandler: guards.requireAuth }, async (req, reply) => {
    const { u } = querySchema.parse(req.query);
    const { body, contentType } = await images.get(u);
    return reply
      .header("Content-Type", contentType)
      .header("Cache-Control", "private, max-age=31536000, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .send(body);
  });
};
