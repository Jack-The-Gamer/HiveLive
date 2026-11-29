import { networkInterfaces } from "node:os";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { TorrentNetworkView } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";

// Settings → Network connection for torrents (addendum 3). The engine's binding and kill switch are tested in
// @hivelive/torrent-clients (engine-process.test.ts) and on Linux in Docker.

let ctx: TestContext;
let admin: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});

const url = "/api/v1/settings/download-client/network";
const get = async () => (await ctx.app.inject({ method: "GET", url, cookies: admin })).json() as TorrentNetworkView;
const put = (network: unknown) => ctx.app.inject({ method: "PUT", url, cookies: admin, payload: { network } });
const clientStatus = async () =>
  (await ctx.app.inject({ method: "GET", url: "/api/v1/downloads/client-status", cookies: admin })).json() as {
    paused: { reason: string } | null;
  };

describe("network connection for torrents", () => {
  it("lists this machine's connections (not loopback) and starts unbound", async () => {
    const view = await get();
    expect(view.network).toBeNull();
    expect(view.status).toMatchObject({ network: null, suspended: null });
    const expected = Object.entries(networkInterfaces())
      .filter(([, list]) => list?.some((a) => !a.internal))
      .map(([name]) => name)
      .sort((a, b) => a.localeCompare(b));
    expect(view.connections.map((c) => c.name)).toEqual(expected);
  });

  it("saves the choice; a missing connection shows as down and pauses torrents for everyone to see", async () => {
    const res = await put("hivelive-no-such-connection");
    expect(res.statusCode).toBe(200);
    expect((res.json() as TorrentNetworkView).status.network).toEqual({ name: "hivelive-no-such-connection", address: null, up: false });
    expect((await get()).network).toBe("hivelive-no-such-connection");
    expect((await clientStatus()).paused?.reason).toMatch(/hivelive-no-such-connection.*down/);

    const member = await ctx.signIn("MEMBER", "member");
    const seen = await ctx.app.inject({ method: "GET", url: "/api/v1/downloads/client-status", cookies: member });
    expect(seen.json().paused?.reason).toMatch(/down/);

    expect((await put(null)).json()).toMatchObject({ network: null, status: { network: null, suspended: null } });
    expect((await clientStatus()).paused).toBeNull();
  });

  it("refuses an empty name", async () => {
    expect((await put("")).statusCode).toBe(400);
  });
});
