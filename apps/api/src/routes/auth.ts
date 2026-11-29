import { randomBytes } from "node:crypto";
import type { CookieSerializeOptions } from "@fastify/cookie";
import type { FastifyPluginAsync } from "fastify";
import {
  FIRST_RUN_SETTING,
  disableTotpSchema,
  loginRequestSchema,
  setupRequestSchema,
  totpCodeSchema,
  usernameSchema,
  type AuthStatus,
} from "@hivelive/shared";
import { totpUri, verifyTotp } from "@hivelive/shared/node";
import { SESSION_COOKIE, toPublicUser } from "../auth/guard.js";
import {
  TOTP_PENDING_COOKIE,
  acceptSecondFactor,
  beginTotp,
  clearSignInFailures,
  clearTotpSetup,
  createRecoveryCodes,
  endTotpPending,
  isLocked,
  lockedError,
  noteSignInFailure,
  pendingTotpSecret,
  startTotpSetup,
  takeTotpPending,
} from "../auth/sign-in.js";
import { HttpError } from "../lib/errors.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import type { RouteDeps } from "../app.js";
import { RATE_LIMITS } from "../lib/rate-limits.js";

// Per client IP; stops password guessing on internet-exposed instances.
const authRateLimit = RATE_LIMITS.auth;

export const authRoutes: FastifyPluginAsync<RouteDeps> = async (app, { config, prisma, sessions, guards, kv, secrets }) => {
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
    if (!user || !ok) {
      if (user && !isLocked(user) && (await noteSignInFailure(prisma, user))) throw lockedError();
      throw new HttpError(401, "INVALID_CREDENTIALS", "Wrong username or password");
    }
    if (isLocked(user)) throw lockedError();
    if (user.totpSecret) {
      const pending = await beginTotp(kv, user.id);
      reply.setCookie(TOTP_PENDING_COOKIE, pending, { ...cookieOptions, maxAge: 5 * 60 });
      return { totpRequired: true as const };
    }
    await clearSignInFailures(prisma, user.id);
    const token = await sessions.create(user.id);
    reply.setCookie(SESSION_COOKIE, token, cookieOptions);
    return { user: toPublicUser(user) };
  });

  app.post("/login/totp", { config: { rateLimit: authRateLimit } }, async (req, reply) => {
    const input = totpCodeSchema.parse(req.body);
    const pending = req.cookies[TOTP_PENDING_COOKIE];
    const userId = await takeTotpPending(kv, pending);
    const user = userId ? await prisma.user.findUnique({ where: { id: userId } }) : null;
    if (!user || !pending) throw new HttpError(401, "UNAUTHENTICATED", "Sign in again, then enter the code");
    if (isLocked(user)) throw lockedError();
    const ok = await acceptSecondFactor(prisma, secrets, user, input.code);
    if (!ok) {
      if (await noteSignInFailure(prisma, user)) throw lockedError();
      throw new HttpError(401, "INVALID_CODE", "That code isn't right");
    }
    await endTotpPending(kv, pending);
    reply.clearCookie(TOTP_PENDING_COOKIE, { path: "/" });
    await clearSignInFailures(prisma, user.id);
    const token = await sessions.create(user.id);
    reply.setCookie(SESSION_COOKIE, token, cookieOptions);
    return { user: toPublicUser({ ...user, totpSecret: user.totpSecret }) };
  });

  // A reverse proxy that already signed the person in (Authelia's Remote-User, Authentik's X-authentik-username).
  app.post("/proxy", { config: { rateLimit: authRateLimit } }, async (req, reply) => {
    const header = config.authProxyHeader;
    if (!header) throw new HttpError(401, "UNAUTHENTICATED", "Sign-in through a proxy isn't turned on");
    const raw = req.headers[header.toLowerCase()];
    const value = [raw].flat()[0]?.split(",")[0]?.trim() ?? "";
    const username = usernameSchema.safeParse(value);
    if (!username.success) throw new HttpError(401, "UNAUTHENTICATED", "The proxy didn't give a username HiveLive can use");
    if ((await prisma.user.count()) === 0) throw new HttpError(409, "SETUP_COMPLETE", "Create the admin account first.");
    const existing = await prisma.user.findUnique({ where: { username: username.data } });
    const user =
      existing ??
      (await prisma.user.create({
        data: {
          username: username.data,
          passwordHash: await hashPassword(randomBytes(32).toString("base64url")),
          role: "MEMBER",
        },
      }));
    if (isLocked(user)) throw lockedError();
    await clearSignInFailures(prisma, user.id);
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

  app.post("/totp/start", { preHandler: guards.requireAuth }, async (req) => {
    const row = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { totpSecret: true, username: true } });
    if (row.totpSecret) throw new HttpError(409, "TOTP_ENABLED", "Two-factor is already on");
    const secret = await startTotpSetup(kv, secrets, req.user!.id);
    return { secret, uri: totpUri(row.username, secret) };
  });

  app.post("/totp/confirm", { preHandler: guards.requireAuth }, async (req) => {
    const input = totpCodeSchema.parse(req.body);
    const secret = await pendingTotpSecret(kv, secrets, req.user!.id);
    if (!secret || !verifyTotp(secret, input.code)) throw new HttpError(401, "INVALID_CODE", "That code isn't right. Start again if the code expired.");
    const recovery = createRecoveryCodes();
    await prisma.user.update({
      where: { id: req.user!.id },
      data: { totpSecret: secrets.encrypt(secret), recoveryCodes: JSON.stringify(recovery.hashes) },
    });
    await clearTotpSetup(kv, req.user!.id);
    return { recoveryCodes: recovery.codes };
  });

  app.post("/totp/disable", { preHandler: guards.requireAuth }, async (req) => {
    const input = disableTotpSchema.parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (!user.totpSecret) return { totpEnabled: false };
    if (!(await verifyPassword(user.passwordHash, input.password))) throw new HttpError(401, "INVALID_CREDENTIALS", "Wrong password");
    if (!(await acceptSecondFactor(prisma, secrets, user, input.code))) throw new HttpError(401, "INVALID_CODE", "That code isn't right");
    await prisma.user.update({ where: { id: user.id }, data: { totpSecret: null, recoveryCodes: null } });
    return { totpEnabled: false };
  });
}
