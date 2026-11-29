import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { UpdateStatusView } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";

/** A stand-in for GitHub's "latest release" endpoint. */
let release: { status: number; body: object } = { status: 200, body: {} };
const requests: Array<{ url: string; headers: IncomingHttpHeaders }> = [];
const github = createServer((req, res) => {
  requests.push({ url: req.url ?? "", headers: req.headers });
  res.writeHead(release.status, { "Content-Type": "application/json" }).end(JSON.stringify(release.body));
});

let ctx: TestContext;
let admin: { hl_session: string };

beforeAll(async () => {
  await new Promise<void>((r) => github.listen(0, "127.0.0.1", r));
  ctx = await createTestContext({
    env: {
      UPDATE_CHECK: "true",
      UPDATE_CHECK_API: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
      UPDATE_CHECK_REPO: "someone/hivelive-fork",
      HIVELIVE_VERSION: "1.2.0",
    },
  });
});
afterAll(async () => {
  await ctx.close();
  github.close();
});
beforeEach(async () => {
  await ctx.reset();
  requests.length = 0;
  release = { status: 200, body: { tag_name: "v1.3.0", html_url: "https://github.com/someone/hivelive-fork/releases/tag/v1.3.0", published_at: "2026-11-20T10:00:00Z" } };
  admin = await ctx.signIn("ADMIN");
});

const get = (cookies = admin) => ctx.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies });

describe("update check", () => {
  it("tells admins about a newer release, asking GitHub at most once a day and sending nothing about the server", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      current: "1.2.0",
      enabled: true,
      disabledByServer: false,
      newer: true,
      latest: { version: "1.3.0", url: "https://github.com/someone/hivelive-fork/releases/tag/v1.3.0", publishedAt: "2026-11-20T10:00:00Z" },
      error: null,
    } satisfies Partial<UpdateStatusView>);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("/repos/someone/hivelive-fork/releases/latest");
    // Only what GitHub needs: no cookies, ids or version.
    expect(requests[0]!.headers["user-agent"]).toBe("HiveLive");
    expect(JSON.stringify(requests[0]!.headers)).not.toMatch(/1\.2\.0|hl_session/);

    await get();
    expect(requests).toHaveLength(1);
    // "Check now" asks again.
    release.body = { ...release.body, tag_name: "v1.2.0" };
    const now = await ctx.app.inject({ method: "POST", url: "/api/v1/settings/updates/check", cookies: admin });
    expect(now.json()).toMatchObject({ newer: false, latest: { version: "1.2.0" } });
    expect(requests).toHaveLength(2);
  });

  it("copes with no releases yet, and with GitHub failing", async () => {
    release = { status: 404, body: { message: "Not Found" } };
    expect((await get()).json()).toMatchObject({ latest: null, newer: false, error: null });
    release = { status: 503, body: {} };
    const failed = (await ctx.app.inject({ method: "POST", url: "/api/v1/settings/updates/check", cookies: admin })).json() as UpdateStatusView;
    expect(failed).toMatchObject({ latest: null, newer: false });
    expect(failed.error).toMatch(/HTTP 503/);
  });

  it("can be switched off by an admin, and then never asks", async () => {
    const off = await ctx.app.inject({ method: "PUT", url: "/api/v1/settings/updates", cookies: admin, payload: { enabled: false } });
    expect(off.json()).toMatchObject({ enabled: false, latest: null, newer: false });
    await get();
    expect(requests).toHaveLength(0);
    const member = await ctx.signIn("MEMBER");
    expect((await get(member)).statusCode).toBe(403);
  });

  it("stays off when the server says so (UPDATE_CHECK=false)", async () => {
    const locked = await createTestContext({ env: { UPDATE_CHECK: "false", HIVELIVE_VERSION: "1.2.0" } });
    try {
      const who = await locked.signIn("ADMIN", "admin-locked");
      const res = await locked.app.inject({ method: "GET", url: "/api/v1/settings/updates", cookies: who });
      expect(res.json()).toMatchObject({ enabled: false, disabledByServer: true, current: "1.2.0" });
      expect(requests).toHaveLength(0);
    } finally {
      await locked.close();
    }
  });
});
