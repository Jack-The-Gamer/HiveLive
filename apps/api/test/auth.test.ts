import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { testRuntimeIsLite } from "@hivelive/runtime/testing";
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
  it("reports database and redis as up", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/health" });
    expect(res.statusCode).toBe(200);
    // Lite mode has no Redis to report.
    const checks = testRuntimeIsLite() ? { database: true } : { database: true, redis: true };
    expect(res.json()).toEqual({ status: "ok", checks });
  });
});

describe("first-run setup", () => {
  it("reports setup required on a fresh install", async () => {
    const res = await ctx.app.inject({ method: "GET", url: `${AUTH}/status` });
    expect(res.json()).toEqual({ setupRequired: true, user: null });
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
    expect(signedOut.json()).toEqual({ setupRequired: false, user: null });
    const signedIn = await ctx.app.inject({ method: "GET", url: `${AUTH}/status`, cookies: { hl_session: sessionCookie(res) } });
    expect(signedIn.json()).toEqual({ setupRequired: false, user: res.json().user });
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
});
