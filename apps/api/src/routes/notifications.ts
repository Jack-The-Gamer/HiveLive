import type { FastifyPluginAsync } from "fastify";
import { markReadSchema, webhookInputSchema } from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

type IdParams = { Params: { id: string } };

/**
 * Your notifications, under /notifications:
 *   GET    /                    latest notifications and the unread count
 *   POST   /read                { ids? } mark some (or all) read
 *   DELETE /:id
 *   GET    /follow              the shows you follow
 *   PUT    /follow/:itemId      follow a show for new episodes
 *   DELETE /follow/:itemId
 *   GET    /settings            your webhook (host only)
 *   PUT    /settings            { type, url } test it, then save it
 *   POST   /settings/test       { type, url } send a test message
 *   DELETE /settings
 *   POST   /check               admin: check every followed show now
 */
export const notificationRoutes: FastifyPluginAsync<RouteDeps> = async (app, { notifications, guards }) => {
  app.addHook("preHandler", guards.requireAuth);

  app.get("/", (req) => notifications.list(req.user!.id));

  app.post("/read", async (req, reply) => {
    await notifications.markRead(req.user!.id, markReadSchema.parse(req.body ?? {}).ids);
    return reply.code(204).send();
  });

  app.get("/follow", (req) => notifications.following(req.user!.id));

  app.put<IdParams>("/follow/:id", async (req, reply) => {
    await notifications.follow(req.user!.id, req.params.id);
    return reply.code(204).send();
  });

  app.delete<IdParams>("/follow/:id", async (req, reply) => {
    await notifications.unfollow(req.user!.id, req.params.id);
    return reply.code(204).send();
  });

  app.get("/settings", (req) => notifications.settings(req.user!.id));

  app.put("/settings", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, (req) =>
    notifications.saveWebhook(req.user!.id, webhookInputSchema.parse(req.body)),
  );

  app.post("/settings/test", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req) => {
    await notifications.testWebhook(webhookInputSchema.parse(req.body));
    return { ok: true };
  });

  app.delete("/settings", async (req, reply) => {
    await notifications.removeWebhook(req.user!.id);
    return reply.code(204).send();
  });

  app.post("/check", { preHandler: guards.requireAdmin }, async (_req, reply) => {
    await notifications.checkNow();
    return reply.code(202).send({ queued: true });
  });

  app.delete<IdParams>("/:id", async (req, reply) => {
    await notifications.remove(req.user!.id, req.params.id);
    return reply.code(204).send();
  });
};
