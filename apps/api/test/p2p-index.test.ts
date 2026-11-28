import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildP2pEntries } from "@hivelive/shared";
import { sealP2pEntry } from "@hivelive/shared/node";
import { createTestContext, type TestContext } from "./helpers.js";

const hash = "ab".repeat(20);
const peerId = "cd".repeat(16);

let ctx: TestContext;
let admin: { hl_session: string };
let member: { hl_session: string };

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await ctx.reset();
  admin = await ctx.signIn("ADMIN", "admin");
  member = await ctx.signIn("MEMBER", "member");
});

describe("P2P index", () => {
  it("is off until an admin turns it on, and other servers need the network key", async () => {
    const saved = await ctx.app.inject({
      method: "PUT",
      url: "/api/v1/settings/p2p-index",
      cookies: admin,
      payload: { contribute: false, acceptRemote: true },
    });
    expect(saved.statusCode).toBe(200);
    const key = saved.json().networkKey as string;
    expect(key.length).toBeGreaterThan(16);

    const refused = await ctx.app.inject({ method: "POST", url: "/api/v1/p2p/announce", payload: {} });
    expect(refused.statusCode).toBe(401);

    const memberCall = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/p2p/announce",
      cookies: member,
      payload: {},
    });
    expect(memberCall.statusCode).toBe(403);
    expect(memberCall.json().error.code).toBe("P2P_NETWORK_KEY");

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
    const announced = await ctx.app.inject({
      method: "POST",
      url: "/api/v1/p2p/announce",
      headers: { authorization: `Bearer ${key}` },
      payload: { peerId, entries: [{ ...sealP2pEntry(draft!), seeding: true }] },
    });
    expect(announced.statusCode).toBe(204);

    const found = await ctx.app.inject({
      method: "GET",
      url: "/api/v1/p2p/search?q=night&type=movie",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(found.statusCode).toBe(200);
    expect(found.json().results[0]).toMatchObject({ title: "Night of the Living Dead (1968)", seeders: 1, quality: "1080p" });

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
