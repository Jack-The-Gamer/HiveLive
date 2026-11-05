import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QUEUES, type LibraryItemDetail, type LibraryItemSummary, type NotificationsResponse } from "@hivelive/shared";
import { createTestContext, type TestContext } from "./helpers.js";

let ctx: TestContext;
let admin: { hl_session: string };
let adminId: string;
let checkQueue: Queue;
const received: string[] = [];
const hooks = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    received.push(body);
    res.writeHead(req.url?.includes("broken") ? 404 : 200).end();
  });
});
let hookBase: string;

beforeAll(async () => {
  ctx = await createTestContext({ env: { WEBHOOK_ALLOW_LOCALHOST: "true" } });
  checkQueue = new Queue(QUEUES.checkEpisodes, { connection: ctx.redis });
  await new Promise<void>((r) => hooks.listen(0, "127.0.0.1", r));
  hookBase = `http://127.0.0.1:${(hooks.address() as AddressInfo).port}`;
});
afterAll(async () => {
  hooks.close();
  await checkQueue.close();
  await ctx.close();
});
beforeEach(async () => {
  await ctx.reset();
  received.length = 0;
  admin = await ctx.signIn("ADMIN");
  adminId = (await ctx.prisma.user.findFirstOrThrow({ where: { role: "ADMIN" } })).id;
});

const req = (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: object, cookies = admin) =>
  ctx.app.inject({ method, url: `/api/v1${url}`, cookies, ...(payload ? { payload } : {}) });

async function seedShow() {
  const item = await ctx.prisma.libraryItem.create({ data: { type: "TV", title: "Severance" } });
  const season = await ctx.prisma.season.create({ data: { libraryItemId: item.id, seasonNumber: 1 } });
  const episodes = [];
  for (const n of [1, 2, 3]) {
    const e = await ctx.prisma.episode.create({ data: { seasonId: season.id, episodeNumber: n } });
    if (n === 1) {
      await ctx.prisma.mediaFile.create({ data: { path: `/media/TV/Severance/S01E0${n}.mkv`, sizeBytes: 10n, container: "mkv", libraryItemId: item.id, episodeId: e.id } });
    }
    episodes.push(e);
  }
  return { item, episodes };
}

describe("following", () => {
  it("follows a show, queues an episode check, and shows it on the title", async () => {
    const { item } = await seedShow();
    await checkQueue.obliterate({ force: true });
    expect((await req("PUT", `/notifications/follow/${item.id}`)).statusCode).toBe(204);
    expect((await req("PUT", `/notifications/follow/${item.id}`)).statusCode).toBe(204); // idempotent
    expect(await ctx.prisma.notificationRule.count()).toBe(1);
    const jobs = await checkQueue.getJobs(["waiting", "delayed", "prioritized"]);
    expect(jobs.map((j) => j.data)).toContainEqual({ libraryItemId: item.id });
    expect(((await req("GET", `/library/${item.id}`)).json() as LibraryItemDetail).following).toBe(true);
    expect((await req("GET", "/notifications/follow")).json()).toEqual([{ id: item.id, title: "Severance", posterUrl: null, airingStatus: null }]);

    expect((await req("DELETE", `/notifications/follow/${item.id}`)).statusCode).toBe(204);
    expect(((await req("GET", `/library/${item.id}`)).json() as LibraryItemDetail).following).toBe(false);
  });

  it("only follows shows", async () => {
    const movie = await ctx.prisma.libraryItem.create({ data: { type: "MOVIE", title: "Sintel" } });
    expect((await req("PUT", `/notifications/follow/${movie.id}`)).statusCode).toBe(422);
    expect((await req("PUT", "/notifications/follow/nope")).statusCode).toBe(404);
  });

  it("counts only episodes you have on library cards, while listing the rest on the title", async () => {
    const { item } = await seedShow(); // 3 episodes known, 1 downloaded
    const [summary] = (await req("GET", "/library")).json() as LibraryItemSummary[];
    expect(summary).toMatchObject({ episodeCount: 1, seasonCount: 1, fileCount: 1 });
    const detail = (await req("GET", `/library/${item.id}`)).json() as LibraryItemDetail;
    expect(detail.seasons[0]!.episodes.map((e) => e.file !== null)).toEqual([true, false, false]);
  });

  it("lets admins run the check now", async () => {
    const member = await ctx.signIn("MEMBER");
    expect((await req("POST", "/notifications/check", undefined, member)).statusCode).toBe(403);
    expect((await req("POST", "/notifications/check")).statusCode).toBe(202);
  });
});

describe("the notification list", () => {
  it("lists your notifications newest first, marks them read and deletes them", async () => {
    const { item, episodes } = await seedShow();
    const member = await ctx.signIn("MEMBER");
    const memberId = (await ctx.prisma.user.findFirstOrThrow({ where: { role: "MEMBER" } })).id;
    const make = (userId: string, i: number, kind = "episode-aired") =>
      ctx.prisma.notification.create({
        data: { userId, kind, libraryItemId: item.id, episodeId: episodes[i]!.id, title: `Note ${i}`, createdAt: new Date(Date.now() - (10 - i) * 1000) },
      });
    await make(adminId, 0, "episode-added");
    await make(adminId, 1);
    await make(memberId, 2);

    const list = (await req("GET", "/notifications")).json() as NotificationsResponse;
    expect(list.unread).toBe(2);
    expect(list.items.map((n) => n.title)).toEqual(["Note 1", "Note 0"]);
    expect(list.items[0]).toMatchObject({ kind: "episode-aired", read: false, link: { kind: "search", q: "Severance S01E02" } });
    expect(list.items[1]!.link).toMatchObject({ kind: "play" }); // episode 1 is downloaded

    expect((await req("POST", "/notifications/read", { ids: [list.items[0]!.id] })).statusCode).toBe(204);
    expect(((await req("GET", "/notifications")).json() as NotificationsResponse).unread).toBe(1);
    await req("POST", "/notifications/read", {});
    expect(((await req("GET", "/notifications")).json() as NotificationsResponse).unread).toBe(0);
    expect(((await req("GET", "/notifications", undefined, member)).json() as NotificationsResponse).unread).toBe(1); // theirs untouched

    expect((await req("DELETE", `/notifications/${list.items[1]!.id}`)).statusCode).toBe(204);
    expect(((await req("GET", "/notifications")).json() as NotificationsResponse).items).toHaveLength(1);
  });
});

describe("webhook settings", () => {
  it("tests the webhook before saving it, and only shows its host afterwards", async () => {
    const url = `${hookBase}/topic-secret-123`;
    const saved = await req("PUT", "/notifications/settings", { type: "ntfy", url });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ webhook: { type: "ntfy", host: new URL(hookBase).host } });
    expect(received).toEqual(["New episodes of shows you follow will show up here."]);
    const row = await ctx.prisma.notificationSettings.findUniqueOrThrow({ where: { userId: adminId } });
    expect(row.webhookUrlEnc).not.toContain("topic-secret-123");

    expect((await req("POST", "/notifications/settings/test", { type: "json", url })).json()).toEqual({ ok: true });
    expect(JSON.parse(received[1]!)).toMatchObject({ source: "hivelive", title: "Test from HiveLive" });

    expect((await req("DELETE", "/notifications/settings")).statusCode).toBe(204);
    expect((await req("GET", "/notifications/settings")).json()).toEqual({ webhook: null });
  });

  it("doesn't save a webhook that fails", async () => {
    const res = await req("PUT", "/notifications/settings", { type: "discord", url: `${hookBase}/broken` });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.message).toMatch(/404/);
    expect(await ctx.prisma.notificationSettings.count()).toBe(0);
    expect((await req("PUT", "/notifications/settings", { type: "discord", url: "ftp://example.com" })).statusCode).toBe(400);
  });
});
