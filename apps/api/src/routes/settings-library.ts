import type { FastifyPluginAsync } from "fastify";
import {
  createFolderSchema,
  FIRST_RUN_SETTING,
  folderCheckSchema,
  folderListQuerySchema,
  libraryFolderInputSchema,
} from "@hivelive/shared";
import type { RouteDeps } from "../app.js";

/**
 * Admin-only. The library folder (and the built-in client's download folder with it), the folder browser that
 * picks it, and finishing first-run setup (addendum 2, phase E).
 */
export const librarySettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { libraryFolders, prisma, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  app.get("/", () => libraryFolders.view());

  app.put("/", (req) => libraryFolders.save(libraryFolderInputSchema.parse(req.body)));

  app.post("/check", (req) => libraryFolders.check(folderCheckSchema.parse(req.body).mediaRoot));

  app.get("/folders", (req) => libraryFolders.list(folderListQuerySchema.parse(req.query).path));

  app.post("/folders", async (req, reply) => reply.code(201).send(await libraryFolders.createFolder(createFolderSchema.parse(req.body))));

  // First run is done (or skipped): the admin isn't sent to it again.
  app.post("/first-run/finish", async (_req, reply) => {
    await prisma.appSetting.deleteMany({ where: { key: FIRST_RUN_SETTING } });
    return reply.code(204).send();
  });
};
