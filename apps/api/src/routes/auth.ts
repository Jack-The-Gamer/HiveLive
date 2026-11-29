import type { CookieSerializeOptions } from "@fastify/cookie";
import type { FastifyPluginAsync } from "fastify";
import { FIRST_RUN_SETTING, loginRequestSchema, setupRequestSchema, type AuthStatus } from "@hivelive/shared";
import { SESSION_COOKIE, toPublicUser } from "../auth/guard.js";
import { HttpError } from "../lib/errors.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import type { RouteDeps } from "../app.js";
import { RATE_LIMITS } from "../lib/rate-limits.js";

// Per client IP; stops password guessing on internet-exposed instances.
const authRateLimit = RATE_LIMITS.auth;

export const authRoutes: FastifyPluginAsync<RouteDeps> = async (app, { config, prisma, sessions, guards }) => {
  const cookieOptions: CookieSerializeOptions = {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.sessionCookieSecure,
    maxAge: config.sessionTtlSeconds,
  };

  app.get("/status", async (req): Promise<AuthStatus> => {
    const user = await guards.currentUser(req);
    let firstRun = false;
    if (user?.role === "ADMIN") {
      const row = await prisma.appSetting.findUnique({ where: { key: FIRST_RUN_SETTING } });
      firstRun = (row?.value as { pending?: boolean } | null)?.pending === true;
    }
    return { setupRequired: (await prisma.user.count()) === 0, user, firstRun };
  });

  // First run: creates the admin account. Locked once any user exists.
  app.post("/setup", { config: { rateLimit: authRateLimit } }, async (req, reply) => {
    const input = setupRequestSchema.parse(req.body);
    const passwordHash = await hashPassword(input.password);

    const user = await prisma.$transaction(
      async (tx) => {
        if ((await tx.user.count()) > 0) {
          throw new HttpError(409, "SETUP_COMPLETE", "HiveLive is already set up. Sign in instead.");
        }
        const admin = await tx.user.create({
          data: {
            username: input.username,
            passwordHash,
            role: "ADMIN",
            acknowledgedTermsAt: new Date(),
          },
        });
        // A new install: the admin goes through first-run setup next. Installs set up before it never see it.
        const value = { pending: true };
        await tx.appSetting.upsert({ where: { key: FIRST_RUN_SETTING }, create: { key: FIRST_RUN_SETTING, value }, update: { value } });
        return admin;
      },
      { isolationLevel: "Serializable" },
    );

    const token = await sessions.create(user.id);
    reply.setCookie(SESSION_COOKIE, token, cookieOptions);
    return reply.code(201).send({ user: toPublicUser(user) });
  });

  app.post("/login", { config: { rateLimit: authRateLimit } }, async (req, reply) => {
    const input = loginRequestSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { username: input.username } });
    const ok = await verifyPassword(user?.passwordHash, input.password);
    if (!user || !ok) throw new HttpError(401, "INVALID_CREDENTIALS", "Wrong username or password");

    const token = await sessions.create(user.id);
    reply.setCookie(SESSION_COOKIE, token, cookieOptions);
    return { user: toPublicUser(user) };
  });

  app.post("/logout", async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await sessions.destroy(token);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/me", { preHandler: guards.requireAuth }, async (req) => {
    return { user: req.user };
  });
};
