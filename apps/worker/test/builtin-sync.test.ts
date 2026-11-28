import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebTorrent from "webtorrent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient, type DownloadJob } from "@hivelive/db";
import { createTestRuntime, testDatabaseUrl } from "@hivelive/runtime/testing";
import { loadWorkspaceEnv, SecretBox } from "@hivelive/shared/node";
import { BuiltinClient } from "@hivelive/torrent-clients";
import { TorrentEngine } from "@hivelive/torrent-clients/engine";
import { createDownloadSync } from "../src/download-sync.js";

loadWorkspaceEnv();
const prisma = createPrismaClient(testDatabaseUrl());
const { kv } = createTestRuntime(prisma);
const root = mkdtempSync(join(tmpdir(), "hl-builtin-sync-"));

let seeder: WebTorrent;
let engine: TorrentEngine;
let builtin: BuiltinClient;
let magnet: string;
let infoHash: string;

beforeAll(async () => {
  const release = join(root, "seed", "Show S01E01");
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, "Show.S01E01.mkv"), randomBytes(1_000_000));
  seeder = new WebTorrent({ dht: false, tracker: false, lsd: false, natUpnp: false, natPmp: false });
  seeder.on("error", () => {});
  await new Promise((r) => seeder.once("listening", r));
  infoHash = await new Promise<string>((resolve) =>
    (seeder as unknown as { seed: (p: string, o: object, cb: (t: { infoHash: string }) => void) => void }).seed(release, { announce: [] }, (t) =>
      resolve(t.infoHash),
    ),
  );
  magnet = `magnet:?xt=urn:btih:${infoHash}&x.pe=127.0.0.1:${seeder.torrentPort}`;
  engine = new TorrentEngine({ previewRoot: join(root, "preview"), discovery: "magnet-peers" });
  builtin = new BuiltinClient(engine);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "DownloadClientConfig" CASCADE');
}, 30_000);

afterAll(async () => {
  await engine.close();
  await new Promise<void>((r) => seeder.destroy(() => r()));
  await kv.close();
  await prisma.$disconnect();
  rmSync(root, { recursive: true, force: true });
});

describe("download sync with the built-in client", () => {
  it("is used when no client is saved, and reports the finished download's folder", async () => {
    const user = await prisma.user.create({ data: { username: "admin", passwordHash: "x", role: "ADMIN" } });
    const job = await prisma.downloadJob.create({
      data: { userId: user.id, title: "Show S01E01", source: "sealed", infoHash, clientJobId: infoHash, status: "QUEUED" },
    });
    await builtin.add({ source: magnet, tags: ["hivelive", `hivelive-${job.id}`], savePath: join(root, "downloads") });

    const completed: DownloadJob[] = [];
    const errors: string[] = [];
    const sync = createDownloadSync({
      prisma,
      events: kv,
      secrets: new SecretBox(Buffer.alloc(32, 9)),
      builtin,
      log: { info: () => {}, error: (m: string) => void errors.push(m) },
      onCompleted: async (j) => void completed.push(j),
    });

    const deadline = Date.now() + 20_000;
    while (completed.length === 0 && Date.now() < deadline) {
      await sync.tick();
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(errors).toEqual([]);
    expect(completed).toHaveLength(1);
    const saved = await prisma.downloadJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(saved).toMatchObject({ status: "SEEDING", progress: 1, downloadedPath: join(root, "downloads", infoHash, "Show S01E01") });
  });

  it("says so when the built-in client is chosen but this process doesn't have it", async () => {
    await prisma.downloadClientConfig.create({ data: { type: "builtin", baseUrl: "" } });
    const errors: string[] = [];
    const sync = createDownloadSync({
      prisma,
      events: kv,
      secrets: new SecretBox(Buffer.alloc(32, 9)),
      builtin: null,
      log: { info: () => {}, error: (m: string) => void errors.push(m) },
    });
    await prisma.downloadJob.updateMany({ data: { status: "DOWNLOADING" } });
    await sync.tick();
    expect(errors).toEqual([expect.stringMatching(/built-in download client only runs when HiveLive is a single process/)]);
  });
});
