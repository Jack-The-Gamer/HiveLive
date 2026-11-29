import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import type { PrismaClient, User } from "@hivelive/db";
import type { PublicUser } from "@hivelive/shared";
import { HttpError } from "../lib/errors.js";
import type { SessionStore } from "./session-store.js";

export const SESSION_COOKIE = "hl_session";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by requireAuth. */
    user: PublicUser | null;
  }
}

export function toPublicUser(user: Pick<User, "id" | "username" | "role" | "totpSecret">): PublicUser {
  return { id: user.id, username: user.username, role: user.role, totpEnabled: user.totpSecret != null };
}

export function createAuthGuards(prisma: PrismaClient, sessions: SessionStore) {
  async function resolveUser(req: FastifyRequest): Promise<PublicUser | null> {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return null;
    const session = await sessions.get(token);
    if (!session) return null;
    const user = await prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, username: true, role: true, totpSecret: true },
    });
    if (!user) {
      await sessions.destroy(token);
      return null;
    }
    return toPublicUser(user);
  }

  const requireAuth: preHandlerAsyncHookHandler = async (req: FastifyRequest, _reply: FastifyReply) => {
    req.user = await resolveUser(req);
    if (!req.user) throw new HttpError(401, "UNAUTHENTICATED", "Sign in to continue");
  };

  const requireAdmin: preHandlerAsyncHookHandler = async function (req, reply) {
    await requireAuth.call(this, req, reply);
    if (req.user?.role !== "ADMIN") throw new HttpError(403, "FORBIDDEN", "Admins only");
  };

  return { requireAuth, requireAdmin, currentUser: resolveUser };
}
