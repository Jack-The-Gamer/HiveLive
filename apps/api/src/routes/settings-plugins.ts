import type { FastifyPluginAsync } from "fastify";
import { PluginError } from "@hivelive/plugins";
import { pluginUpdateSchema, type NotificationPluginView } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import type { RouteDeps } from "../app.js";

/**
 * Admin, under /settings/plugins (blueprint §7/§11):
 *   GET  /        installed plugins (rescans the plugins folder first) and where that folder is
 *   PUT  /:id     { enabled } turn one on or off
 * Installing is copying a plugin's folder into PLUGINS_DIR; removing is deleting it.
 */
export const pluginSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { plugins, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  app.get("/", async () => ({ dir: plugins.dir, plugins: await plugins.list() }));

  app.put<{ Params: { id: string } }>("/:id", async (req) => {
    const { enabled } = pluginUpdateSchema.parse(req.body);
    try {
      await plugins.setEnabled(req.params.id, enabled);
    } catch (err) {
      if (err instanceof PluginError) throw new HttpError(422, "PLUGIN_UNAVAILABLE", err.message);
      throw err;
    }
    const view = (await plugins.list()).find((p) => p.id === req.params.id);
    if (!view) throw new HttpError(404, "NOT_FOUND", "No plugin with that id");
    return view;
  });
};

/** Any signed-in user: enabled notification plugins and what they ask for (to set one up as your webhook). */
export const notificationPluginRoutes: FastifyPluginAsync<RouteDeps> = async (app, { plugins, guards }) => {
  app.get("/", { preHandler: guards.requireAuth }, async (): Promise<NotificationPluginView[]> =>
    (await plugins.enabledOfKind("notification")).map((m) => ({ id: m.id, name: m.name, description: m.description ?? null, configFields: m.configFields })),
  );
};
