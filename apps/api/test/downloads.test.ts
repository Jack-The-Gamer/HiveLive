import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { io as connect } from "socket.io-client";
import type { DownloadView, SearchResponse, ServerEvent } from "@hivelive/shared";
import { startMockQbittorrent } from "../../../scripts/mock-qbittorrent.mjs";
import { startMockTransmission } from "../../../scripts/mock-transmission.mjs";
import { createTestContext, type TestContext } from "./helpers.js";
import { startMockTorznab } from "./mock-torznab.js";

const GB = 1024 ** 3;
const MAGNET_HASH = "d".repeat(40);
const URL_HASH = "e".repeat(40);

let ctx: TestContext;
let torznab: Awaited<ReturnType<typeof startMockTorznab>>;
let qbit: Awaited<ReturnType<typeof startMockQbittorrent>>;
let admin: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext();
  torznab = await startMockTorznab({
    key: [
      { title: "Sintel 2010 1080p", infoHash: MAGNET_HASH, seeders: 10, sizeBytes: GB, magnet: true },
      { title: "Sintel 2010 720p", infoHash: URL_HASH, seeders: 5, sizeBytes: GB / 2 },
    ],
  });
  qbit = await startMockQbittorrent({ durationMs: 60_000 });
});
afterAll(async () => {
  await ctx.close();
  await torznab.close();
  await qbit.close();
});
beforeEach(async () => {
  await ctx.reset();
  qbit.torrents.clear();
  admin = await ctx.signIn("ADMIN");
  await ctx.app.inject({
    method: "POST",
    url: "/api/v1/settings/indexers",
    cookies: admin,
    payload: { name: "Mock", type: "torznab", baseUrl: torznab.url, apiKey: "key" },
  });
});

async function configureClient(password = "adminadmin") {
  const res = await ctx.app.inject({
    method: "PUT",
    url: "/api/v1/settings/download-client",
    cookies: admin,
    payload: { baseUrl: qbit.url, username: "admin", password, savePath: "/media/downloads" },
  });
  expect(res.statusCode).toBe(200);
  return res.json().client;
}

async function searchResultId(hash: string, cookies = admin): Promise<string> {
  const res = await ctx.app.inject({ method: "GET", url: "/api/v1/search?q=sintel", cookies });
  const result = (res.json() as SearchResponse).results.find((r) => r.infoHash === hash);
  if (!result) throw new Error("result not found");
  return result.id;
}

async function addDownload(resultId: string, cookies = admin) {
  return ctx.app.inject({ method: "POST", url: "/api/v1/downloads", cookies, payload: { resultId } });
}

describe("download client settings", () => {
  it("saves credentials encrypted and keeps the password when it's omitted", async () => {
    const view = await configureClient();
    expect(view).toEqual({
      type: "qbittorrent",
      baseUrl: qbit.url,
      username: "admin",
      hasPassword: true,
      savePath: "/media/downloads",
      remotePath: null,
      localPath: null,
      downloadLimitKib: null,
      uploadLimitKib: null,
      seedRatio: null,
      seedHours: null,
      maxActive: null,
      mapPort: false,
    });

    const row = await ctx.prisma.downloadClientConfig.findFirstOrThrow();
    expect(row.passwordEnc).toMatch(/^v1\./);

    const get = await ctx.app.inject({ method: "GET", url: "/api/v1/settings/download-client", cookies: admin });
    expect(get.body).not.toContain("adminadmin");

    // Editing the URL without re-typing the password still tests OK.
    const test = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/settings/download-client/test",
      cookies: admin,
      payload: { baseUrl: qbit.url, username: "admin" },
    });
    expect(test.json()).toMatchObject({ ok: true, version: "v5.0.4" });
  });

  it("explains a failed connection test", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/settings/download-client/test",
      cookies: admin,
      payload: { baseUrl: qbit.url, username: "admin", password: "wrong" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/rejected the username or password/);
  });

  it("is admin-only, but members can see whether one is configured", async () => {
    await configureClient();
    const member = await ctx.signIn("MEMBER");
    const settings = await ctx.app.inject({ method: "GET", url: "/api/v1/settings/download-client", cookies: member });
    expect(settings.statusCode).toBe(403);
    const status = await ctx.app.inject({ method: "GET", url: "/api/v1/downloads/client-status", cookies: member });
    expect(status.json()).toEqual({ configured: true, paused: null });
  });
});

describe("downloads", () => {
  it("sends a search result to qBittorrent and tracks it", async () => {
    await configureClient();
    const res = await addDownload(await searchResultId(MAGNET_HASH));
    expect(res.statusCode).toBe(201);
    const view: DownloadView = res.json();
    expect(view).toMatchObject({ title: "Sintel 2010 1080p", status: "QUEUED", infoHash: MAGNET_HASH, addedBy: "admin" });

    const torrent = qbit.torrents.get(MAGNET_HASH);
    expect(torrent?.tags).toEqual(["hivelive", `hivelive-${view.id}`]);
    expect(torrent?.savePath).toBe("/media/downloads");

    const row = await ctx.prisma.downloadJob.findUniqueOrThrow({ where: { id: view.id } });
    expect(row.source).toMatch(/^v1\./); // encrypted
    expect(row.clientJobId).toBe(MAGNET_HASH);

    const list = await ctx.app.inject({ method: "GET", url: "/api/v1/downloads", cookies: admin });
    expect(list.json()).toHaveLength(1);
  });

  it("leaves the client id for .torrent URLs to be resolved by tag", async () => {
    await configureClient();
    const view: DownloadView = (await addDownload(await searchResultId(URL_HASH))).json();
    const row = await ctx.prisma.downloadJob.findUniqueOrThrow({ where: { id: view.id } });
    expect(row.clientJobId).toBeNull();
    expect([...qbit.torrents.values()][0]?.tags).toContain(`hivelive-${view.id}`);
  });

  it("refuses duplicates, expired results, and missing clients", async () => {
    const resultId = await searchResultId(MAGNET_HASH);

    const noClient = await addDownload(resultId);
    expect(noClient.statusCode).toBe(409);
    expect(noClient.json().error.code).toBe("NO_DOWNLOAD_CLIENT");

    await configureClient();
    expect((await addDownload(resultId)).statusCode).toBe(201);
    const dup = await addDownload(resultId);
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("ALREADY_DOWNLOADING");

    const expired = await addDownload("not-a-real-result");
    expect(expired.statusCode).toBe(410);
  });

  it("reports qBittorrent being down without creating a job", async () => {
    await configureClient();
    await ctx.prisma.downloadClientConfig.updateMany({ data: { baseUrl: "http://127.0.0.1:1" } });
    const res = await addDownload(await searchResultId(MAGNET_HASH));
    expect(res.statusCode).toBe(502);
    expect(res.json().error.message).toMatch(/Couldn't connect to qBittorrent/);
    expect(await ctx.prisma.downloadJob.count()).toBe(0);
  });

  it("pauses, resumes and removes", async () => {
    await configureClient();
    const { id } = (await addDownload(await searchResultId(MAGNET_HASH))).json() as DownloadView;
    await ctx.prisma.downloadJob.update({ where: { id }, data: { status: "DOWNLOADING" } });

    const paused = await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${id}/pause`, cookies: admin });
    expect(paused.json().status).toBe("PAUSED");
    expect(qbit.torrents.get(MAGNET_HASH)?.resumedAt).toBeNull();

    const pausedAgain = await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${id}/pause`, cookies: admin });
    expect(pausedAgain.statusCode).toBe(409);

    const resumed = await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${id}/resume`, cookies: admin });
    expect(resumed.json().status).toBe("DOWNLOADING");
    expect(qbit.torrents.get(MAGNET_HASH)?.resumedAt).not.toBeNull();

    const removed = await ctx.app.inject({ method: "DELETE", url: `/api/v1/downloads/${id}?deleteFiles=true`, cookies: admin });
    expect(removed.statusCode).toBe(204);
    expect(qbit.torrents.has(MAGNET_HASH)).toBe(false);
    expect(await ctx.prisma.downloadJob.count()).toBe(0);
  });

  it("works the same with Transmission", async () => {
    const tr = await startMockTransmission({ durationMs: 60_000 });
    try {
      const saved = await ctx.app.inject({
        method: "PUT",
        url: "/api/v1/settings/download-client",
        cookies: admin,
        payload: { type: "transmission", baseUrl: tr.url, username: "admin", password: "adminadmin", savePath: "/media/downloads" },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json().client).toMatchObject({ type: "transmission", baseUrl: tr.url });
      const test = await ctx.app.inject({
        method: "POST",
        url: "/api/v1/settings/download-client/test",
        cookies: admin,
        payload: { type: "transmission", baseUrl: tr.url, username: "admin", password: "adminadmin" },
      });
      expect(test.json()).toEqual({ ok: true, version: "4.0.6 (mock)" });

      const { id } = (await addDownload(await searchResultId(MAGNET_HASH))).json() as DownloadView;
      expect(tr.torrents.get(MAGNET_HASH)).toMatchObject({ downloadDir: "/media/downloads", labels: ["hivelive", `hivelive-${id}`] });
      await ctx.prisma.downloadJob.update({ where: { id }, data: { status: "DOWNLOADING" } });
      expect((await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${id}/pause`, cookies: admin })).json().status).toBe("PAUSED");
      expect(tr.torrents.get(MAGNET_HASH)?.resumedAt).toBeNull();
      expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/downloads/${id}`, cookies: admin })).statusCode).toBe(204);
      expect(tr.torrents.size).toBe(0);
    } finally {
      await tr.close();
    }
  });

  it("lets members download", async () => {
    await configureClient();
    const member = await ctx.signIn("MEMBER");
    const res = await addDownload(await searchResultId(MAGNET_HASH, member), member);
    expect(res.statusCode).toBe(201);
    expect(res.json().addedBy).toBe("member");
  });

  it("lets members change only their own downloads; admins can change any", async () => {
    await configureClient();
    const member = await ctx.signIn("MEMBER");
    const other = await ctx.signIn("MEMBER", "other");
    const id = (await addDownload(await searchResultId(MAGNET_HASH, member), member)).json().id as string;

    // Everyone sees it...
    const list = await ctx.app.inject({ method: "GET", url: "/api/v1/downloads", cookies: other });
    expect(list.json().map((d: { id: string }) => d.id)).toContain(id);
    // ...but another member can't pause or delete it.
    for (const [method, url] of [
      ["POST", `/api/v1/downloads/${id}/pause`],
      ["DELETE", `/api/v1/downloads/${id}?deleteFiles=true`],
    ] as const) {
      const res = await ctx.app.inject({ method, url, cookies: other });
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("NOT_YOUR_DOWNLOAD");
    }
    expect((await ctx.app.inject({ method: "POST", url: `/api/v1/downloads/${id}/pause`, cookies: member })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "DELETE", url: `/api/v1/downloads/${id}`, cookies: admin })).statusCode).toBe(204);
  });
});

describe("realtime events", () => {
  let baseUrl: string;

  beforeAll(async () => {
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    baseUrl = `http://127.0.0.1:${(ctx.app.server.address() as AddressInfo).port}`;
  });

  it("pushes download updates to signed-in browsers", async () => {
    await configureClient();
    const socket = connect(baseUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      extraHeaders: { cookie: `hl_session=${admin.hl_session}` },
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.on("connect", resolve);
        socket.on("connect_error", reject);
      });
      const received = new Promise<ServerEvent>((resolve) => socket.on("download:updated", resolve));
      await addDownload(await searchResultId(MAGNET_HASH));
      const event = await received;
      expect(event.type === "download:updated" && event.download.infoHash).toBe(MAGNET_HASH);
    } finally {
      socket.close();
    }
  });

  it("rejects signed-in connections from another site (WebSocket hijacking)", async () => {
    const socket = connect(baseUrl, {
      path: "/socket.io",
      transports: ["websocket"],
      // Another app on the same host: SameSite cookies would still be sent.
      extraHeaders: { cookie: `hl_session=${admin.hl_session}`, origin: "http://127.0.0.1:5000" },
    });
    try {
      const err = await new Promise<Error>((resolve) => socket.on("connect_error", resolve));
      expect(err.message).not.toBe("");
      expect(socket.connected).toBe(false);
    } finally {
      socket.close();
    }
  });

  it("rejects connections without a session", async () => {
    const socket = connect(baseUrl, { path: "/socket.io", transports: ["websocket"] });
    try {
      const err = await new Promise<Error>((resolve) => socket.on("connect_error", resolve));
      expect(err.message).toBe("UNAUTHENTICATED");
    } finally {
      socket.close();
    }
  });
});
