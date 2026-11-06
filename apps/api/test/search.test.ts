import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { IndexerView, SearchResponse } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";
import { startMockTorznab } from "./mock-torznab.js";

const GB = 1024 ** 3;
const h = (c: string) => c.repeat(40);

let ctx: TestContext;
let mock: Awaited<ReturnType<typeof startMockTorznab>>;
let admin: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext({ indexerOptions: { timeoutMs: 2_000 } });
  mock = await startMockTorznab({
    "key-a": [
      { title: "Night of the Living Dead 1968 1080p", infoHash: h("a"), seeders: 50, sizeBytes: 2 * GB },
      { title: "Night of the Living Dead 1968 720p", infoHash: h("b"), seeders: 10, sizeBytes: 1 * GB },
    ],
    "key-b": [
      // Same torrent as the first key-a item, but with a bigger swarm here.
      { title: "Night of the Living Dead 1968 1080p", infoHash: h("a"), seeders: 80, sizeBytes: 2 * GB },
      { title: "Night of the Living Dead 1968 2160p", infoHash: h("c"), seeders: 0, sizeBytes: 8 * GB },
    ],
  });
});
afterAll(async () => {
  await ctx.close();
  await mock.close();
});
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN");
});

async function addIndexer(name: string, apiKey: string, baseUrl = mock.url): Promise<IndexerView> {
  const res = await ctx.app.inject({
    method: "POST",
    url: "/api/v1/settings/indexers",
    cookies: admin,
    payload: { name, type: "torznab", baseUrl, apiKey },
  });
  expect(res.statusCode).toBe(201);
  return res.json();
}

async function search(query: string, cookies = admin) {
  return ctx.app.inject({ method: "GET", url: `/api/v1/search?${query}`, cookies });
}

describe("indexer settings", () => {
  it("stores API keys encrypted and never returns them", async () => {
    const view = await addIndexer("Indexer A", "key-a");
    expect(JSON.stringify(view)).not.toContain("key-a");
    expect(view).not.toHaveProperty("apiKeyEnc");

    const row = await ctx.prisma.indexerConfig.findUniqueOrThrow({ where: { id: view.id } });
    expect(row.apiKeyEnc).toMatch(/^v1\./);
    expect(row.apiKeyEnc).not.toContain("key-a");

    const list = await ctx.app.inject({ method: "GET", url: "/api/v1/settings/indexers", cookies: admin });
    expect(list.body).not.toContain("key-a");
    expect(list.json()).toHaveLength(1);
  });

  it("tests connections and explains failures", async () => {
    const test = (apiKey: string, baseUrl = mock.url) =>
      ctx.app.inject({
        method: "POST",
        url: "/api/v1/settings/indexers/test",
        cookies: admin,
        payload: { name: "x", type: "torznab", baseUrl, apiKey },
      });

    expect((await test("key-a")).json()).toMatchObject({ ok: true });

    const badKey = await test("wrong");
    expect(badKey.statusCode).toBe(400);
    expect(badKey.json().error).toMatchObject({ code: "INDEXER_UNREACHABLE" });
    expect(badKey.json().error.message).toContain("Invalid API Key");

    const unreachable = await test("key-a", "http://127.0.0.1:1/api");
    expect(unreachable.statusCode).toBe(400);
    expect(unreachable.json().error.message).toMatch(/Couldn't connect/);
  });

  it("is admin-only", async () => {
    const member = await ctx.signIn("MEMBER");
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/settings/indexers", cookies: member });
    expect(res.statusCode).toBe(403);
  });

  it("can disable and delete an indexer", async () => {
    const view = await addIndexer("Indexer A", "key-a");
    const patch = await ctx.app.inject({
      method: "PATCH",
      url: `/api/v1/settings/indexers/${view.id}`,
      cookies: admin,
      payload: { enabled: false },
    });
    expect(patch.json().enabled).toBe(false);
    expect((await search("q=night")).json().indexers).toEqual([]);

    const del = await ctx.app.inject({ method: "DELETE", url: `/api/v1/settings/indexers/${view.id}`, cookies: admin });
    expect(del.statusCode).toBe(204);
    expect(await ctx.prisma.indexerConfig.count()).toBe(0);
  });
});

describe("search", () => {
  it("merges indexers, keeps the healthiest duplicate, and hides download links", async () => {
    await addIndexer("Indexer A", "key-a");
    await addIndexer("Indexer B", "key-b");

    const res = await search("q=night of the living dead");
    expect(res.statusCode).toBe(200);
    const body: SearchResponse = res.json();

    expect(body.results.map((r) => r.infoHash)).toEqual([h("a"), h("b"), h("c")]); // sorted by seeders
    expect(body.results[0]).toMatchObject({ seeders: 80, indexerName: "Indexer B", quality: "1080p" });
    expect(body.indexers.every((i) => i.ok)).toBe(true);
    expect(res.body).not.toContain("apikey");
    expect(res.body).not.toContain("key-a");
  });

  it("applies quality, seeder and size filters without re-querying", async () => {
    await addIndexer("Indexer A", "key-a");
    await addIndexer("Indexer B", "key-b");

    const first = (await search("q=night")).json() as SearchResponse;
    expect(first.cached).toBe(false);
    const searchesAfterFirst = mock.searchCount;

    const quality = (await search("q=night&quality=720p,2160p")).json() as SearchResponse;
    expect(quality.results.map((r) => r.quality).sort()).toEqual(["2160p", "720p"]);
    expect(quality.cached).toBe(true);

    const seeded = (await search("q=night&minSeeders=5")).json() as SearchResponse;
    expect(seeded.results).toHaveLength(2);
    expect(seeded.totalBeforeFilters).toBe(3);

    const small = (await search("q=night&maxSizeGB=1.5")).json() as SearchResponse;
    expect(small.results.map((r) => r.infoHash)).toEqual([h("b")]);

    expect(mock.searchCount).toBe(searchesAfterFirst);
  });

  it("reports a failing indexer while still returning the others", async () => {
    await addIndexer("Indexer A", "key-a");
    await addIndexer("Broken", "key-a", "http://127.0.0.1:1/api");

    const body = (await search("q=night")).json() as SearchResponse;
    expect(body.results).toHaveLength(2);
    const broken = body.indexers.find((i) => i.name === "Broken");
    expect(broken).toMatchObject({ ok: false });
    expect(broken?.error).toMatch(/Couldn't connect/);
  });

  it("is available to members and validates the query", async () => {
    await addIndexer("Indexer A", "key-a");
    const member = await ctx.signIn("MEMBER");
    expect((await search("q=night", member)).statusCode).toBe(200);

    const tooShort = await search("q=n", member);
    expect(tooShort.statusCode).toBe(400);
    expect(tooShort.json().error.fields).toHaveProperty("q");
  });

  it("requires sign-in", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/api/v1/search?q=night" });
    expect(res.statusCode).toBe(401);
  });

  it("limits how often one client can search, so indexers don't ban the server", async () => {
    await addIndexer("Indexer A", "key-a");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await search("q=night")).statusCode);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});
