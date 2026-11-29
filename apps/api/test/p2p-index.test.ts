import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildP2pEntries } from "@hivelive/shared";
import { sealP2pEntry } from "@hivelive/shared/node";
import { createTestContext, type TestContext } from "./helpers.js";

const hash = "ab".repeat(20);
const peerId = "cd".repeat(16);

const [draft] = buildP2pEntries([
  {
    infoHash: hash,
    title: "Night of the Living Dead",
    year: 1968,
    mediaType: "movie",
    tmdbId: 10331,
    sizeBytes: 700_000_000,
    quality: "1080p",
    language: "en",
    season: null,
    episode: null,
    episodeTitle: null,
  },
]);
const entry = { ...sealP2pEntry(draft!), seeding: true };

describe("P2P index", () => {
  describe("the install that keeps the shared index", () => {
    let ctx: TestContext;
    let admin: { hl_session: string };
    let member: { hl_session: string };

    beforeAll(async () => {
      ctx = await createTestContext({ env: { P2P_INDEX_COORDINATOR: "true" } });
    });
    afterAll(() => ctx.close());
    beforeEach(async () => {
      await ctx.reset();
      admin = await ctx.signIn("ADMIN", "admin");
      member = await ctx.signIn("MEMBER", "member");
    });

    it("lists what any HiveLive publishes, and search shows it only after this one opts in", async () => {
      const before = await ctx.app.inject({
        method: "GET",
        url: "/api/v1/search?q=night%20of%20the%20living%20dead",
        cookies: member,
      });
      expect(before.json().results).toEqual([]);

      const announced = await ctx.app.inject({
        method: "POST",
        url: "/api/v1/p2p/announce",
        payload: { peerId, entries: [entry] },
      });
      expect(announced.statusCode).toBe(204);

      const found = await ctx.app.inject({
        method: "GET",
        url: "/api/v1/p2p/search?q=night&type=movie",
      });
      expect(found.statusCode).toBe(200);
      expect(found.json().results[0]).toMatchObject({ title: "Night of the Living Dead (1968)", seeders: 1, quality: "1080p" });

      const stillOff = await ctx.app.inject({
        method: "GET",
        url: "/api/v1/search?q=night%20of%20the%20living%20dead",
        cookies: member,
      });
      expect(stillOff.json().results).toEqual([]);

      const saved = await ctx.app.inject({
        method: "PUT",
        url: "/api/v1/settings/p2p-index",
        cookies: admin,
        payload: { contribute: true },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toMatchObject({ contribute: true, sharedIndex: true });
      expect(saved.json().networkKey).toBeUndefined();

      const search = await ctx.app.inject({
        method: "GET",
        url: "/api/v1/search?q=night%20of%20the%20living%20dead",
        cookies: member,
      });
      expect(search.statusCode).toBe(200);
      expect(search.json().results[0]).toMatchObject({
        indexerName: "P2P Library",
        quality: "1080p",
        infoHash: hash,
        seeders: 1,
      });
      expect(search.json().indexers.map((i: { name: string }) => i.name)).toContain("P2P Library");
    });
  });

  describe("an install that joins the shared index", () => {
    const seen: Array<{ url: string; authorization: string | undefined }> = [];
    const index = createServer((req, res) => {
      seen.push({ url: req.url ?? "", authorization: req.headers.authorization });
      if (req.method === "GET" && req.url?.startsWith("/api/v1/p2p/search")) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ results: [{ ...entry, seeders: 4 }] }));
        return;
      }
      res.writeHead(204).end();
      drain(req);
    });

    let ctx: TestContext;
    let admin: { hl_session: string };
    let member: { hl_session: string };

    beforeAll(async () => {
      await new Promise<void>((resolve) => index.listen(0, "127.0.0.1", resolve));
      const port = (index.address() as AddressInfo).port;
      ctx = await createTestContext({ env: { P2P_INDEX_URL: `http://127.0.0.1:${port}` } });
    });
    afterAll(async () => {
      await ctx.close();
      index.close();
    });
    beforeEach(async () => {
      await ctx.reset();
      seen.length = 0;
      admin = await ctx.signIn("ADMIN", "admin");
      member = await ctx.signIn("MEMBER", "member");
    });

    it("searches the shared index after opting in, and does not keep the index itself", async () => {
      const closed = await ctx.app.inject({ method: "POST", url: "/api/v1/p2p/announce", payload: {} });
      expect(closed.statusCode).toBe(404);

      const saved = await ctx.app.inject({
        method: "PUT",
        url: "/api/v1/settings/p2p-index",
        cookies: admin,
        payload: { contribute: true, scope: "all" },
      });
      expect(saved.json()).toMatchObject({ contribute: true, sharedIndex: true });

      const search = await ctx.app.inject({
        method: "GET",
        url: "/api/v1/search?q=night%20of%20the%20living%20dead",
        cookies: member,
      });
      expect(search.json().results[0]).toMatchObject({ indexerName: "P2P Library", infoHash: hash, seeders: 4 });
      expect(seen.some((call) => call.url.startsWith("/api/v1/p2p/search") && call.authorization === undefined)).toBe(true);
    });
  });
});

function drain(req: IncomingMessage): void {
  req.resume();
}
