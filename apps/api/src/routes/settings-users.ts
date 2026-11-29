import type { FastifyPluginAsync } from "fastify";
import type { User } from "@hivelive/db";
import { createUserSchema, type AccountSummary } from "@hivelive/shared";
import { isLocked, clearSignInFailures } from "../auth/sign-in.js";
import { HttpError } from "../lib/errors.js";
import { hashPassword } from "../lib/password.js";
import type { RouteDeps } from "../app.js";

/**
 * Admin, under /settings/users:
 *   GET    /                 the accounts on this HiveLive
 *   POST   /                 add a member
 *   DELETE /:id              remove an account (not yourself, and not the last admin)
 *   POST   /:id/unlock       clear a sign-in lock
 *   POST   /:id/totp/disable turn off two-factor when someone has lost their phone
 */
export const userSettingsRoutes: FastifyPluginAsync<RouteDeps> = async (app, { prisma, guards }) => {
  app.addHook("preHandler", guards.requireAdmin);

  app.get("/", async () => {
    const users = await prisma.user.findMany({ orderBy: { username: "asc" } });
    return { users: users.map(summary) };
  });

  app.post("/", async (req, reply) => {
    const input = createUserSchema.parse(req.body);
    if (await prisma.user.findUnique({ where: { username: input.username } })) {
      throw new HttpError(409, "USERNAME_TAKEN", "That username is already in use");
    }
    const user = await prisma.user.create({
      data: { username: input.username, passwordHash: await hashPassword(input.password), role: "MEMBER" },
    });
    return reply.code(201).send({ user: summary(user) });
  });

  app.delete<{ Params: { id: string } }>("/:id", async (req, reply) => {
    if (req.params.id === req.user?.id) throw new HttpError(400, "NOT_YOURSELF", "You can't remove your own account");
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) throw new HttpError(404, "NOT_FOUND", "No such account");
    if (user.role === "ADMIN" && (await prisma.user.count({ where: { role: "ADMIN" } })) <= 1) {
      throw new HttpError(400, "LAST_ADMIN", "HiveLive needs at least one admin");
    }
    await prisma.user.delete({ where: { id: user.id } });
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>("/:id/unlock", async (req) => {
    if (!(await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true } }))) {
      throw new HttpError(404, "NOT_FOUND", "No such account");
    }
    await clearSignInFailures(prisma, req.params.id);
    return { locked: false };
  });

  app.post<{ Params: { id: string } }>("/:id/totp/disable", async (req) => {
    if (!(await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true } }))) {
      throw new HttpError(404, "NOT_FOUND", "No such account");
    }
    await prisma.user.update({ where: { id: req.params.id }, data: { totpSecret: null, recoveryCodes: null } });
    return { totpEnabled: false };
  });
};

function summary(user: User): AccountSummary {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    totpEnabled: user.totpSecret != null,
    locked: isLocked(user),
  };
}
