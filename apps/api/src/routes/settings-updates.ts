import type { FastifyPluginAsync } from "fastify";
import { updateSettingsSchema } from "@hivelive/shared";
import { limit } from "../lib/rate-limits.js";
import type { RouteDeps } from "../app.js";

/**
 * Admin, under /settings/updates (addendum 2, phase D):
 *   GET   /       this version and the latest release (checks GitHub if the last check is a day old)
 *   POST  /check  check now
 *   PUT   /       { enabled } turn checking on or off
 */
export const updateSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { updates, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);
  app.get("/", () => updates.status());
  app.post("/check", limit("updateCheck"), () => updates.status(true));
  app.put("/", (req) => updates.saveSettings(updateSettingsSchema.parse(req.body)));
};
