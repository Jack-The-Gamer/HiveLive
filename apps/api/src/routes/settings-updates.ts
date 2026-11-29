import type { FastifyPluginAsync } from "fastify";
import { updateInstallSchema, updateSettingsSchema } from "@hivelive/shared";
import { limit } from "../lib/rate-limits.js";
import type { RouteDeps } from "../app.js";

/**
 * Admin, under /settings/updates (addendum 2, phase D; addendum 4):
 *   GET   /         this version, the latest release, and whether and how it can be installed (checks GitHub if
 *                   the last check is a day old)
 *   POST  /check    check now
 *   POST  /install  { version } download, verify and install that release; HiveLive restarts on it
 *   PUT   /         { enabled } turn checking on or off
 */
export const updateSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { updates, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);
  app.get("/", () => updates.status());
  app.post("/check", limit("updateCheck"), () => updates.status(true));
  app.post("/install", limit("updateInstall"), (req) => updates.install(updateInstallSchema.parse(req.body).version));
  app.put("/", (req) => updates.saveSettings(updateSettingsSchema.parse(req.body)));
};
