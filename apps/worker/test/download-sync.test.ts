import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Redis } from "ioredis";
import { createPrismaClient, type DownloadJob } from "@hivelive/db";
import type { ServerEvent } from "@hivelive/shared";
import { EVENTS_CHANNEL, loadWorkspaceEnv, SecretBox } from "@hivelive/shared/node";
import { startMockQbittorrent } from "../../../scripts/mock-qbittorrent.mjs";
import { createDownloadSync } from "../src/download-sync.js";

loadWorkspaceEnv();
const prisma = createPrismaClient(process.env.DATABASE_URL_TEST);
const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
redisUrl.pathname = "/15";
const redis = new Redis(redisUrl.toString());
const secrets = new SecretBox(Buffer.alloc(32, 9));

const HASH = "f".repeat(40);
const DURATION_MS = 300;

let qbit: Awaited<ReturnType<typeof startMockQbittorrent>>;
let userId: string;
const completed: DownloadJob[] = [];
/** The sync swallows errors (it's a background loop), so collect them and fail the test on any. */
const syncErrors: string[] = [];
const sync = createDownloadSync({
  prisma,
  redis,
  secrets,
  log: { info: () => {}, error: (m: string) => void syncErrors.push(m) },
  onCompleted: async (job) => void completed.push(job),
});

afterEach(() => {
  expect(syncErrors).toEqual([]);
  syncErrors.length = 0;
});

beforeAll(async () => {
  qbit = await startMockQbittorrent({ durationMs: DURATION_MS });
});
afterAll(async () => {
  await qbit.close();
  await prisma.$disconnect();
  await redis.quit();
});
beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "DownloadClientConfig" CASCADE');
  qbit.torrents.clear();
  completed.length = 0;
  userId = (await prisma.user.create({ data: { username: "admin", passwordHash: "x", role: "ADMIN" } })).id;
  await prisma.downloadClientConfig.create({
    data: {
      type: "qbittorrent",
      baseUrl: qbit.url,
      usernameEnc: secrets.encrypt("admin"),
      passwordEnc: secrets.encrypt("adminadmin"),
    },
  });
});

async function addTorrent(source: string, tags: string[]) {
  const body = new URLSearchParams({ username: "admin", password: "adminadmin" });
  const login = await fetch(`${qbit.url}/api/v2/auth/login`, { method: "POST", body });
  const sid = login.headers.get("set-cookie")!.match(/SID=([^;]+)/)![1];
  const form = new FormData();
  form.set("urls", source);
  form.set("tags", tags.join(","));
  await fetch(`${qbit.url}/api/v2/torrents/add`, { method: "POST", body: form, headers: { cookie: `SID=${sid}` } });
}

function createJob(data: Partial<DownloadJob> = {}) {
  return prisma.downloadJob.create({
    data: { userId, title: "Sintel 2010", source: "sealed", infoHash: HASH, clientJobId: HASH, status: "QUEUED", ...data },
  });
}

describe("download sync", () => {
  it("mirrors progress, publishes events, and reports completion once", async () => {
    const job = await createJob();
    await addTorrent(`magnet:?xt=urn:btih:${HASH}&dn=Sintel`, ["hivelive", `hivelive-${job.id}`]);

    const subscriber = redis.duplicate();
    const events: ServerEvent[] = [];
    await subscriber.subscribe(EVENTS_CHANNEL);
    subscriber.on("message", (_c, m) => events.push(JSON.parse(m)));

    try {
      await sync.tick();
      const downloading = await prisma.downloadJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(downloading.status).toBe("DOWNLOADING");
      expect(downloading.downloadSpeed).toBeGreaterThan(0);
      expect(downloading.downloadedPath).toBe("/downloads/Sintel");

      await new Promise((r) => setTimeout(r, DURATION_MS + 50));
      await sync.tick();
      const done = await prisma.downloadJob.findUniqueOrThrow({ where: { id: job.id } });
      expect(done).toMatchObject({ status: "SEEDING", progress: 1, downloadSpeed: null, eta: null });
      expect(completed.map((j) => j.id)).toEqual([job.id]);

      // Seeding jobs are no longer polled, so completion fires once.
      await sync.tick();
      expect(completed).toHaveLength(1);

      await vi.waitFor(() => expect(events.length).toBeGreaterThanOrEqual(2));
      const last = events.at(-1);
      expect(last?.type === "download:updated" && last.download.status).toBe("SEEDING");
    } finally {
      await subscriber.quit();
    }
  });

  it("finds torrents added by URL through their tag", async () => {
    const job = await createJob({ infoHash: null, clientJobId: null });
    await addTorrent("http://indexer/download/123", ["hivelive", `hivelive-${job.id}`]);

    await sync.tick();
    const row = await prisma.downloadJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row.clientJobId).toMatch(/^[a-f0-9]{40}$/);
    expect(row.infoHash).toBe(row.clientJobId);
    expect(row.status).toBe("DOWNLOADING");
  });

  it("marks jobs whose torrent disappeared as failed, after a grace period", async () => {
    const fresh = await createJob();
    const old = await createJob({ infoHash: "1".repeat(40), clientJobId: "1".repeat(40), createdAt: new Date(Date.now() - 120_000) });

    await sync.tick();
    expect((await prisma.downloadJob.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("QUEUED");
    const failed = await prisma.downloadJob.findUniqueOrThrow({ where: { id: old.id } });
    expect(failed.status).toBe("FAILED");
    expect(failed.errorMessage).toMatch(/removed from the download client/);
  });
});
