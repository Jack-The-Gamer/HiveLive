import { createServer, type AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient, saveP2pSettings } from "@hivelive/db";
import { createTestRuntime, testDatabaseUrl } from "@hivelive/runtime/testing";
import { buildP2pEntries } from "@hivelive/shared";
import { announceFromPeer, createIndexIdentity, IndexChannel, loadWorkspaceEnv, sealP2pEntry, SecretBox } from "@hivelive/shared/node";
import type { TorrentClient, TorrentInfo } from "@hivelive/torrent-clients";
import { P2pMesh } from "../src/p2p-mesh.js";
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
    const identity = createIndexIdentity();
    await saveP2pSettings(prisma, {
      contribute: true,
      paused: false,
      scope: "all",
      libraryItemIds: [],
      peerId: identity.peerId,
      indexKey: identity.pkcs8,
    });

    const client = fakeClient({ hash: infoHash, status: "PAUSED" });
    await syncP2pIndex({ prisma, secrets, kv, log: silent, clientFor: async () => client });

    const entry = await prisma.p2pEntry.findUniqueOrThrow({ where: { infoHash }, include: { announcements: true } });
    expect(entry.title).toBe("Sintel (2010)");
    expect(entry.quality).toBe("1080p");
    expect(entry.announcements).toMatchObject([{ peerId: identity.peerId, seeding: true }]);
    expect(client.resumed).toEqual([infoHash]);

    await saveP2pSettings(prisma, {
      contribute: false,
      paused: false,
      scope: "all",
      libraryItemIds: [],
      peerId: identity.peerId,
      indexKey: identity.pkcs8,
    });
    await syncP2pIndex({ prisma, secrets, kv, log: silent, clientFor: async () => client });
    expect(await prisma.p2pEntry.count()).toBe(0);
    expect(client.paused).toEqual([infoHash]);
  });

  it("exchanges listings with another HiveLive and does not keep that peer's address", async () => {
    const theirs = "b".repeat(40);
    const theirIdentity = createIndexIdentity();
    const ourIdentity = createIndexIdentity();
    let seenPeer = "";
    let listingWasPlaintext = false;
    const peer = createServer((socket) => {
      const listener = IndexChannel.listener(theirIdentity);
      const chunks: Buffer[] = [];
      let stage: "hello" | "listing" = "hello";
      socket.on("data", (chunk) => {
        chunks.push(chunk);
        let buf = Buffer.concat(chunks);
        chunks.length = 0;
        while (buf.length >= 4) {
          const length = buf.readUInt32BE(0);
          if (buf.length < 4 + length) {
            chunks.push(buf);
            return;
          }
          const body = buf.subarray(4, 4 + length);
          buf = buf.subarray(4 + length);
          if (stage === "hello") {
            listener.takeHello(body);
            stage = "listing";
            socket.write(framed(listener.hello()));
            continue;
          }
          if (body.toString("utf8").includes("Sintel")) listingWasPlaintext = true;
          const remote = announceFromPeer(listener.open(body), listener.remotePeerId());
          seenPeer = remote.peerId;
          const reply = Buffer.from(JSON.stringify({ peerId: theirIdentity.peerId, entries: [{ ...listing(theirs), seeding: true }] }));
          socket.end(framed(listener.seal(reply)));
        }
        if (buf.length) chunks.push(buf);
      });
    });
    await new Promise<void>((resolve) => peer.listen(0, "127.0.0.1", resolve));
    const port = (peer.address() as AddressInfo).port;
    const mesh = new P2pMesh({
      prisma,
      log: silent,
      discover: async () => [{ host: "127.0.0.1", port }],
    });
    try {
      const result = await mesh.publish(
        {
          peerId: ourIdentity.peerId,
          entries: [{ ...listing(infoHash), seeding: true }],
        },
        { identity: ourIdentity },
      );
      expect(result.reached).toBe(1);
      expect(result.error).toBeNull();
      expect(seenPeer).toBe(ourIdentity.peerId);
      expect(listingWasPlaintext).toBe(false);
      const stored = await prisma.p2pEntry.findUniqueOrThrow({ where: { infoHash: theirs }, include: { announcements: true } });
      expect(stored.announcements.map((row) => row.peerId)).toEqual([theirIdentity.peerId]);
      const recorded = JSON.stringify(stored, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
      expect(recorded).not.toContain("127.0.0.1");
    } finally {
      await mesh.close();
      await new Promise<void>((resolve) => peer.close(() => resolve()));
    }
  });
});

function framed(body: Buffer): Buffer {
  const out = Buffer.alloc(4 + body.length);
  out.writeUInt32BE(body.length, 0);
  body.copy(out, 4);
  return out;
}

function listing(hash: string) {
  const [draft] = buildP2pEntries([
    {
      infoHash: hash,
      title: "Sintel",
      year: 2010,
      mediaType: "movie",
      tmdbId: null,
      sizeBytes: 5000,
      quality: "1080p",
      language: "en",
      season: null,
      episode: null,
      episodeTitle: null,
    },
  ]);
  return sealP2pEntry(draft!);
}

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
