import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient, saveP2pSettings } from "@hivelive/db";
import { createTestRuntime, testDatabaseUrl } from "@hivelive/runtime/testing";
import { loadWorkspaceEnv, SecretBox } from "@hivelive/shared/node";
import type { TorrentClient, TorrentInfo } from "@hivelive/torrent-clients";
import { syncP2pIndex } from "../src/p2p-sync.js";

loadWorkspaceEnv();
const prisma = createPrismaClient(testDatabaseUrl());
const { kv } = createTestRuntime(prisma);
const secrets = new SecretBox(Buffer.alloc(32, 9));
const infoHash = "e".repeat(40);

afterAll(async () => {
  await prisma.$disconnect();
  await kv.close();
});

beforeEach(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User", "LibraryItem", "AppSetting", "P2pEntry" CASCADE');
});

describe("P2P index sync", () => {
  it("publishes a finished library title and resumes seeding, then withdraws when contribution is turned off", async () => {
    const user = await prisma.user.create({ data: { username: "admin", passwordHash: "x", role: "ADMIN" } });
    const item = await prisma.libraryItem.create({ data: { type: "MOVIE", title: "Sintel", year: 2010 } });
    await prisma.downloadJob.create({
      data: {
        userId: user.id,
        libraryItemId: item.id,
        title: "Sintel.2010.1080p",
        source: "sealed",
        infoHash,
        sizeBytes: 5000n,
        status: "COMPLETE",
        progress: 1,
      },
    });
    await saveP2pSettings(
      prisma,
      {
        contribute: true,
        paused: false,
        scope: "all",
        libraryItemIds: [],
        acceptRemote: false,
        coordinatorUrl: null,
        peerId: "a".repeat(32),
      },
      null,
      (plain) => secrets.encrypt(plain),
    );

    const client = fakeClient({ hash: infoHash, status: "PAUSED" });
    await syncP2pIndex({ prisma, secrets, kv, log: silent, clientFor: async () => client });

    const entry = await prisma.p2pEntry.findUniqueOrThrow({ where: { infoHash }, include: { announcements: true } });
    expect(entry.title).toBe("Sintel (2010)");
    expect(entry.quality).toBe("1080p");
    expect(entry.announcements).toMatchObject([{ peerId: "a".repeat(32), seeding: true }]);
    expect(client.resumed).toEqual([infoHash]);

    await saveP2pSettings(
      prisma,
      {
        contribute: false,
        paused: false,
        scope: "all",
        libraryItemIds: [],
        acceptRemote: false,
        coordinatorUrl: null,
        peerId: "a".repeat(32),
      },
      null,
      (plain) => secrets.encrypt(plain),
    );
    await syncP2pIndex({ prisma, secrets, kv, log: silent, clientFor: async () => client });
    expect(await prisma.p2pEntry.count()).toBe(0);
    expect(client.paused).toEqual([infoHash]);
  });
});

const silent = { info() {}, warn() {}, error() {} };

function fakeClient(initial: { hash: string; status: TorrentInfo["status"] }): TorrentClient & { resumed: string[]; paused: string[] } {
  const torrents = new Map<string, TorrentInfo>([
    [
      initial.hash,
      {
        hash: initial.hash,
        name: "Sintel",
        progress: 1,
        downloadSpeed: 0,
        eta: null,
        status: initial.status,
        rawState: initial.status,
        sizeBytes: 5000,
        contentPath: null,
        tags: [],
      },
    ],
  ]);
  const resumed: string[] = [];
  const paused: string[] = [];
  return {
    resumed,
    paused,
    test: async () => ({ version: "test" }),
    add: async () => undefined,
    list: async ({ hashes }) =>
      (hashes ?? [...torrents.keys()]).flatMap((hash) => {
        const torrent = torrents.get(hash.toLowerCase());
        return torrent ? [torrent] : [];
      }),
    pause: async (hashes) => {
      paused.push(...hashes);
      for (const hash of hashes) {
        const torrent = torrents.get(hash.toLowerCase());
        if (torrent) torrent.status = "PAUSED";
      }
    },
    resume: async (hashes) => {
      resumed.push(...hashes);
      for (const hash of hashes) {
        const torrent = torrents.get(hash.toLowerCase());
        if (torrent) torrent.status = "SEEDING";
      }
    },
    remove: async () => undefined,
  };
}
