import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { totpCode } from "@hivelive/shared/node";
import { createTestContext, type TestContext } from "./helpers.js";

const AUTH = "/api/v1/auth";
const admin = { username: "Admin", password: "correct horse battery", acknowledgeResponsibility: true };

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await ctx.reset();
});

async function setupAdmin() {
  const res = await ctx.app.inject({ method: "POST", url: `${AUTH}/setup`, payload: admin });
  expect(res.statusCode).toBe(201);
  return res;
}

function sessionCookie(res: { cookies: Array<{ name: string; value: string }> }): string {
  const c = res.cookies.find((c) => c.name === "hl_session");
  if (!c) throw new Error("no session cookie set");
  return c.value;
}

describe("health", () => {
  it("reports the database as up", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok", checks: { database: true } });
  });
});

describe("first-run setup", () => {
  it("reports setup required on a fresh install", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${AUTH}/status` });
    expect(res.json()).toEqual({ setupRequired: true, user: null, firstRun: false });
  });

  it("requires the responsibility acknowledgement", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/setup`,
      payload: { ...admin, acknowledgeResponsibility: false },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fields).toHaveProperty("acknowledgeResponsibility");
  });

  it("creates an admin, signs them in, and stores no plaintext password", async () => {
    const res = await setupAdmin();
    expect(res.json().user).toMatchObject({ username: "admin", role: "ADMIN" });

    const cookie = res.cookies.find((c) => c.name === "hl_session");
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });

    const me = await ctx.app.inject({ method: "GET", url: `${AUTH}/me`, cookies: { hl_session: sessionCookie(res) } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.username).toBe("admin");

    const row = await ctx.prisma.user.findUniqueOrThrow({ where: { username: "admin" } });
    expect(row.passwordHash).toMatch(/^\$argon2id\$/);
    expect(row.acknowledgedTermsAt).not.toBeNull();

    // The status says who's signed in, and answers signed out without a 401.
    const signedOut = await ctx.app.inject({ method: "GET", url: `${AUTH}/status` });
    expect(signedOut.statusCode).toBe(200);
    expect(signedOut.json()).toEqual({ setupRequired: false, user: null, firstRun: false });
    const signedIn = await ctx.app.inject({ method: "GET", url: `${AUTH}/status`, cookies: { hl_session: sessionCookie(res) } });
    // The new admin goes through first-run setup next.
    expect(signedIn.json()).toEqual({ setupRequired: false, user: res.json().user, firstRun: true });
  });

  it("refuses a second setup", async () => {
    await setupAdmin();
    const res = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/setup`,
      payload: { ...admin, username: "intruder" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("SETUP_COMPLETE");
  });
});

describe("login and logout", () => {
  it("rejects a wrong password and unknown users the same way", async () => {
    await setupAdmin();
    for (const username of ["admin", "nobody"]) {
      const res = await ctx.app.inject({
        method: "POST",
        url: `${AUTH}/login`,
        payload: { username, password: "wrong password" },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe("INVALID_CREDENTIALS");
    }
  });

  it("logs in case-insensitively, then logout revokes the session", async () => {
    await setupAdmin();
    const login = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login`,
      payload: { username: "ADMIN", password: admin.password },
    });
    expect(login.statusCode).toBe(200);
    const token = sessionCookie(login);

    const logout = await ctx.app.inject({ method: "POST", url: `${AUTH}/logout`, cookies: { hl_session: token } });
    expect(logout.statusCode).toBe(204);

    const me = await ctx.app.inject({ method: "GET", url: `${AUTH}/me`, cookies: { hl_session: token } });
    expect(me.statusCode).toBe(401);
  });

  it("rejects requests without a session", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${AUTH}/me` });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHENTICATED");
  });

  it("rate-limits per client IP from X-Forwarded-For when behind a trusted proxy", async () => {
    const proxied = await createTestContext({ env: { TRUST_PROXY: "true" } });
    try {
      const attempt = (ip: string) =>
        proxied.app.inject({
          method: "POST",
          url: `${AUTH}/login`,
          payload: { username: "x", password: "y" },
          headers: { "x-forwarded-for": ip },
        });
      for (let i = 0; i < 10; i++) await attempt("203.0.113.7");
      expect((await attempt("203.0.113.7")).statusCode).toBe(429);
      // Someone else behind the same proxy isn't locked out.
      expect((await attempt("203.0.113.8")).statusCode).toBe(401);
    } finally {
      await proxied.close();
    }
  });

  it("rate-limits repeated login attempts", async () => {
    const attempt = () =>
      ctx.app.inject({ method: "POST", url: `${AUTH}/login`, payload: { username: "x", password: "y" } });
    for (let i = 0; i < 10; i++) await attempt();
    const res = await attempt();
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe("RATE_LIMITED");
  });

  it("locks the account after five wrong passwords, including a later correct one", async () => {
    await setupAdmin();
    for (let i = 0; i < 4; i++) {
      const res = await ctx.app.inject({ method: "POST", url: `${AUTH}/login`, payload: { username: "admin", password: "nope" } });
      expect(res.statusCode).toBe(401);
    }
    const locked = await ctx.app.inject({ method: "POST", url: `${AUTH}/login`, payload: { username: "admin", password: "nope" } });
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe("ACCOUNT_LOCKED");
    const still = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login`,
      payload: { username: "admin", password: admin.password },
    });
    expect(still.statusCode).toBe(429);
  });

  it("asks for a second code when two-factor is on", async () => {
    const setup = await setupAdmin();
    const cookies = { hl_session: sessionCookie(setup) };
    const start = await ctx.app.inject({ method: "POST", url: `${AUTH}/totp/start`, cookies });
    expect(start.statusCode).toBe(200);
    const secret = start.json().secret as string;
    const confirm = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/totp/confirm`,
      cookies,
      payload: { code: totpCode(secret) },
    });
    expect(confirm.statusCode).toBe(200);
    const recovery = confirm.json().recoveryCodes as string[];
    expect(recovery).toHaveLength(8);

    const login = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login`,
      payload: { username: "admin", password: admin.password },
    });
    expect(login.json()).toEqual({ totpRequired: true });
    const pending = login.cookies.find((c) => c.name === "hl_totp")?.value;
    const done = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login/totp`,
      cookies: { hl_totp: pending! },
      payload: { code: recovery[0] },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().user.totpEnabled).toBe(true);
    const again = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login`,
      payload: { username: "admin", password: admin.password },
    });
    const reused = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login/totp`,
      cookies: { hl_totp: again.cookies.find((c) => c.name === "hl_totp")!.value },
      payload: { code: recovery[0] },
    });
    expect(reused.statusCode).toBe(401);
  });
});

describe("accounts", () => {
  it("lets an admin add a member, and keeps that member out of the list", async () => {
    const setup = await setupAdmin();
    const created = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/settings/users",
      cookies: { hl_session: sessionCookie(setup) },
      payload: { username: "Sam", password: "member-password" },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().user).toMatchObject({ username: "sam", role: "MEMBER" });
    const member = await ctx.app.inject({
      method: "POST",
      url: `${AUTH}/login`,
      payload: { username: "sam", password: "member-password" },
    });
    const denied = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/settings/users",
      cookies: { hl_session: sessionCookie(member) },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("signs in from a proxy header, and ignores the header when it isn't configured", async () => {
    const proxied = await createTestContext({ env: { TRUST_PROXY: "true", AUTH_PROXY_HEADER: "Remote-User" } });
    try {
      await proxied.app.inject({ method: "POST", url: `${AUTH}/setup`, payload: admin });
      const res = await proxied.app.inject({ method: "POST", url: `${AUTH}/proxy`, headers: { "remote-user": "Sam" } });
      expect(res.statusCode).toBe(200);
      expect(res.json().user).toMatchObject({ username: "sam", role: "MEMBER" });
      const off = await ctx.app.inject({ method: "POST", url: `${AUTH}/proxy`, headers: { "remote-user": "Sam" } });
      expect(off.statusCode).toBe(401);
    } finally {
      await proxied.close();
    }
  });
});
