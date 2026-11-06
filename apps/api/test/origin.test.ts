import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isAllowedOrigin, requestHost } from "../src/lib/origin.js";
import { createTestContext, type TestContext } from "./helpers.js";

describe("isAllowedOrigin", () => {
  it.each([
    [undefined, "nas:8080", null, true], // curl, scripts
    ["http://nas:8080", "nas:8080", null, true],
    ["http://NAS:8080", "nas:8080", null, true],
    ["http://nas:5000", "nas:8080", null, false], // another app on the same host: same site, other origin
    ["https://evil.example", "nas:8080", null, false],
    ["null", "nas:8080", null, false], // sandboxed frame
    ["https://hivelive.example.com", "127.0.0.1:3000", "https://hivelive.example.com", true], // proxy rewrote Host
    ["https://hivelive.example.com", "127.0.0.1:3000", null, false],
  ])("origin %s, host %s, public URL %s → %s", (origin, host, publicUrl, allowed) => {
    expect(isAllowedOrigin(origin, host, publicUrl)).toBe(allowed);
  });

  it("uses X-Forwarded-Host only behind a trusted proxy", () => {
    const headers = { host: "api:3000", "x-forwarded-host": "nas:8080, other" };
    expect(requestHost(headers, true)).toBe("nas:8080");
    expect(requestHost(headers, false)).toBe("api:3000");
  });
});

describe("cross-site requests", () => {
  let ctx: TestContext;
  let admin: { hl_session: string };

  beforeAll(async () => {
    ctx = await createTestContext();
    await ctx.reset();
    admin = await ctx.signIn("ADMIN");
  });
  afterAll(() => ctx.close());

  it("refuses state changes from another origin, even with the session cookie", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/notifications/check",
      cookies: admin,
      headers: { host: "nas:8080", origin: "http://nas:5000" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("CROSS_ORIGIN");
  });

  it("allows them from HiveLive's own pages, and reads from anywhere", async () => {
    const own = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { host: "nas:8080", origin: "http://nas:8080" },
    });
    expect(own.statusCode).toBe(204);
    const read = await ctx.app.inject({ method: "GET", url: "/api/v1/auth/status", headers: { host: "nas:8080", origin: "http://nas:5000" } });
    expect(read.statusCode).toBe(200);
  });
});
