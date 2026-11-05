import type { FastifyPluginAsync } from "fastify";
import { indexerInputSchema, indexerUpdateSchema } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import type { RouteDeps } from "../app.js";

type IdParams = { Params: { id: string } };

/** Admin-only CRUD for indexers. API keys are write-only: stored encrypted, never returned. */
export const indexerSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma, secrets, indexers, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  async function findOr404(id: string) {
    const config = await prisma.indexerConfig.findUnique({ where: { id } });
    if (!config) throw new HttpError(404, "NOT_FOUND", "That indexer doesn't exist");
    return config;
  }

  app.get("/", async () => {
    const configs = await prisma.indexerConfig.findMany({ orderBy: [{ priority: "desc" }, { createdAt: "asc" }] });
    return configs.map((c) => indexers.toView(c));
  });

  app.post("/", async (req, reply) => {
    const { apiKey, ...input } = indexerInputSchema.parse(req.body);
    await indexers.checkType(input.type);
    const config = await prisma.indexerConfig.create({ data: { ...input, apiKeyEnc: secrets.encrypt(apiKey) } });
    await indexers.invalidateCache();
    return reply.code(201).send(indexers.toView(config));
  });

  app.patch<IdParams>("/:id", async (req) => {
    await findOr404(req.params.id);
    const { apiKey, ...changes } = indexerUpdateSchema.parse(req.body);
    if (changes.type) await indexers.checkType(changes.type);
    const config = await prisma.indexerConfig.update({
      where: { id: req.params.id },
      data: { ...changes, ...(apiKey ? { apiKeyEnc: secrets.encrypt(apiKey) } : {}) },
    });
    indexers.forget(config.id);
    await indexers.invalidateCache();
    return indexers.toView(config);
  });

  app.delete<IdParams>("/:id", async (req, reply) => {
    const { count } = await prisma.indexerConfig.deleteMany({ where: { id: req.params.id } });
    if (count === 0) throw new HttpError(404, "NOT_FOUND", "That indexer doesn't exist");
    indexers.forget(req.params.id);
    await indexers.invalidateCache();
    return reply.code(204).send();
  });

  /** Test connection details before saving them. */
  app.post("/test", async (req) => {
    const input = indexerInputSchema.parse(req.body);
    await indexers.checkType(input.type);
    return indexers.testConnection(input.type, { baseUrl: input.baseUrl, apiKey: input.apiKey });
  });

  app.post<IdParams>("/:id/test", async (req) => {
    const config = await findOr404(req.params.id);
    return indexers.testConnection(config.type, config);
  });
};
