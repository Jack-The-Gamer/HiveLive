import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestContext, type TestContext } from "./helpers.js";

/**
 * Every route must refuse signed-out requests unless it's listed as public, and the routes that refuse members
 * must match the admin-only list below. A new route that forgets its guard fails here.
 */
const PUBLIC = new Set([
  "GET /api/v1/health",
  "GET /api/v1/auth/status",
  "POST /api/v1/auth/setup",
  "POST /api/v1/auth/login",
  "POST /api/v1/auth/login/totp",
  "POST /api/v1/auth/logout",
  "POST /api/v1/auth/proxy",
]);

let ctx: TestContext;
let member: { hl_session: string };
const routes: string[] = [];

beforeAll(async () => {
  ctx = await createTestContext({
    onRoute: ({ method, url }) => {
      for (const m of [method].flat()) if (m !== "HEAD" && m !== "OPTIONS") routes.push(`${m} ${url}`);
    },
  });
  await ctx.reset();
  await ctx.signIn("ADMIN", "admin");
  member = await ctx.signIn("MEMBER", "member");
});
afterAll(() => ctx.close());

/** Fills route parameters with placeholder ids. */
const call = (route: string, cookies?: Record<string, string>) => {
  const [method, url] = route.split(" ") as [string, string];
  return ctx.app.inject({
    method: method as "GET",
    url: url.replace(/:[A-Za-z]+/g, "x-not-an-id").replace(/\*$/, "x-not-a-file"),
    cookies,
    ...(method === "GET" || method === "DELETE" ? {} : { payload: {} }),
  });
};

describe("route guards", () => {
  it("finds the routes", () => {
    expect(routes.length).toBeGreaterThan(60);
  });

  it("refuses signed-out requests everywhere except the public routes", async () => {
    const open: string[] = [];
    for (const route of routes) {
      if (PUBLIC.has(route)) continue;
      const res = await call(route);
      if (res.statusCode !== 401) open.push(`${route} → ${res.statusCode}`);
    }
    expect(open).toEqual([]);
  });

  it("keeps admin routes from members", async () => {
    const adminOnly: string[] = [];
    for (const route of routes) {
      if (PUBLIC.has(route)) continue;
      const res = await call(route, member);
      if (res.statusCode === 401) throw new Error(`${route}: member session rejected`);
      if (res.statusCode === 403 && res.json().error?.code === "FORBIDDEN") adminOnly.push(route);
    }
    expect(adminOnly.sort()).toMatchInlineSnapshot(`
      [
        "DELETE /api/v1/library/:id",
        "DELETE /api/v1/library/files/:id/subtitles/:trackId",
        "DELETE /api/v1/settings/download-client",
        "DELETE /api/v1/settings/indexers/:id",
        "DELETE /api/v1/settings/metadata",
        "DELETE /api/v1/settings/plugins/:id",
        "DELETE /api/v1/settings/subtitles",
        "DELETE /api/v1/settings/users/:id",
        "GET /api/v1/library/:id/match",
        "GET /api/v1/settings/download-client",
        "GET /api/v1/settings/download-client/network",
        "GET /api/v1/settings/indexers",
        "GET /api/v1/settings/library",
        "GET /api/v1/settings/library/folders",
        "GET /api/v1/settings/metadata",
        "GET /api/v1/settings/p2p-index",
        "GET /api/v1/settings/playback",
        "GET /api/v1/settings/plugins",
        "GET /api/v1/settings/preview",
        "GET /api/v1/settings/subtitles",
        "GET /api/v1/settings/updates",
        "GET /api/v1/settings/users",
        "PATCH /api/v1/settings/indexers/:id",
        "POST /api/v1/library/:id/match",
        "POST /api/v1/library/:id/refresh",
        "POST /api/v1/notifications/check",
        "POST /api/v1/settings/download-client/test",
        "POST /api/v1/settings/indexers",
        "POST /api/v1/settings/indexers/:id/test",
        "POST /api/v1/settings/indexers/test",
        "POST /api/v1/settings/library/check",
        "POST /api/v1/settings/library/first-run/finish",
        "POST /api/v1/settings/library/folders",
        "POST /api/v1/settings/metadata/test",
        "POST /api/v1/settings/p2p-index/sync",
        "POST /api/v1/settings/plugins",
        "POST /api/v1/settings/updates/check",
        "POST /api/v1/settings/updates/install",
        "POST /api/v1/settings/users",
        "POST /api/v1/settings/users/:id/totp/disable",
        "POST /api/v1/settings/users/:id/unlock",
        "PUT /api/v1/settings/download-client",
        "PUT /api/v1/settings/download-client/network",
        "PUT /api/v1/settings/library",
        "PUT /api/v1/settings/metadata",
        "PUT /api/v1/settings/p2p-index",
        "PUT /api/v1/settings/plugins/:id",
        "PUT /api/v1/settings/preview",
        "PUT /api/v1/settings/subtitles",
        "PUT /api/v1/settings/updates",
      ]
    `);
  });
});
