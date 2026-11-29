import type { FastifyPluginAsync } from "fastify";
import { MAX_PLUGIN_ZIP_BYTES, PluginError, PluginPackageError } from "@hivelive/plugins";
import { INDEXER_PLUGIN_PREFIX, pluginUpdateSchema, type NotificationPluginView, type PluginInstallResult } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import { limit } from "../lib/rate-limits.js";
import type { RouteDeps } from "../app.js";

/**
 * Admin, under /settings/plugins (blueprint §7/§11):
 *   GET    /        installed plugins (rescans the plugins folder first) and where that folder is
 *   POST   /        install or update a plugin: the .zip as the body (Content-Type: application/zip)
 *   PUT    /:id     { enabled } turn one on or off
 *   DELETE /:id     remove a plugin (not while an indexer uses it)
 * Copying a plugin's folder into PLUGINS_DIR still works too.
 */
export const pluginSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { plugins, guards, prisma }) => {
  app.addHook("preHandler", guards.requireAdmin);
  // Only these routes take a raw .zip body, and only a small one.
  app.addContentTypeParser("application/zip", { parseAs: "buffer", bodyLimit: MAX_PLUGIN_ZIP_BYTES }, (_req, body, done) => done(null, body));

  const viewOf = async (id: string) => {
    const view = (await plugins.list()).find((p) => p.id === id);
    if (!view) throw new HttpError(404, "NOT_FOUND", "No plugin with that id");
    return view;
  };

  app.get("/", async () => ({ dir: plugins.dir, plugins: await plugins.list() }));

  app.post("/", limit("pluginInstall"), async (req, reply): Promise<PluginInstallResult> => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, "NOT_A_ZIP", "Upload the plugin as a .zip file");
    try {
      const { id, updated, switchedOff } = await plugins.install(new Uint8Array(req.body));
      reply.code(updated ? 200 : 201);
      return { plugin: await viewOf(id), updated, switchedOff };
    } catch (err) {
      if (err instanceof PluginPackageError || err instanceof PluginError) throw new HttpError(422, "BAD_PLUGIN", err.message);
      throw err;
    }
  });

  app.put<{ Params: { id: string } }>("/:id", async (req) => {
    const { enabled } = pluginUpdateSchema.parse(req.body);
    try {
      await plugins.setEnabled(req.params.id, enabled);
    } catch (err) {
      if (err instanceof PluginError) throw new HttpError(422, "PLUGIN_UNAVAILABLE", err.message);
      throw err;
    }
    return viewOf(req.params.id);
  });

  app.delete<{ Params: { id: string } }>("/:id", async (req, reply) => {
    const { id } = req.params;
    const indexer = await prisma.indexerConfig.findFirst({ where: { type: `${INDEXER_PLUGIN_PREFIX}${id}` }, select: { name: true } });
    if (indexer) {
      throw new HttpError(409, "PLUGIN_IN_USE", `The indexer "${indexer.name}" uses this plugin. Remove that indexer first.`);
    }
    try {
      await plugins.uninstall(id);
    } catch (err) {
      if (err instanceof PluginError) throw new HttpError(404, "NOT_FOUND", err.message);
      throw err;
    }
    return reply.code(204).send();
  });
};

/** Any signed-in user: enabled notification plugins and what they ask for (to set one up as your webhook). */
export const notificationPluginRoutes: FastifyPluginAsync<RouteDeps> = async (app, { plugins, guards }) => {
  app.get("/", { preHandler: guards.requireAuth }, async (): Promise<NotificationPluginView[]> =>
    (await plugins.enabledOfKind("notification")).map((m) => ({ id: m.id, name: m.name, description: m.description ?? null, configFields: m.configFields })),
  );
};
