import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockQbittorrent } from "../../../scripts/mock-qbittorrent.mjs";
import { QBittorrentClient, qbStateToStatus, TorrentClientError } from "../src/index.js";

const HASH = "c".repeat(40);
const magnet = `magnet:?xt=urn:btih:${HASH}&dn=Sintel%202010`;

describe("qbStateToStatus", () => {
  it("maps 4.x and 5.x states", () => {
    expect(qbStateToStatus("downloading", 0.5)).toBe("DOWNLOADING");
    expect(qbStateToStatus("metaDL", 0)).toBe("DOWNLOADING");
    expect(qbStateToStatus("pausedDL", 0.5)).toBe("PAUSED");
    expect(qbStateToStatus("stoppedDL", 0.5)).toBe("PAUSED");
    expect(qbStateToStatus("queuedDL", 0)).toBe("QUEUED");
    expect(qbStateToStatus("stalledUP", 1)).toBe("SEEDING");
    expect(qbStateToStatus("stoppedUP", 1)).toBe("SEEDING");
    expect(qbStateToStatus("missingFiles", 1)).toBe("FAILED");
  });
});

for (const apiVersion of ["2.8.3", "2.11.2"]) {
  describe(`QBittorrentClient against Web API ${apiVersion}`, () => {
    let mock: Awaited<ReturnType<typeof startMockQbittorrent>>;
    let client: QBittorrentClient;

    beforeAll(async () => {
      mock = await startMockQbittorrent({ durationMs: 60_000, apiVersion });
      client = new QBittorrentClient({ baseUrl: mock.url, username: "admin", password: "adminadmin" });
    });
    afterAll(() => mock.close());

    it("logs in and reports the version", async () => {
      expect((await client.test()).version).toMatch(/^v5/);
    });

    it("adds, lists, pauses, resumes and removes torrents", async () => {
      await client.add({ source: magnet, tags: ["hivelive", "hivelive-job1"], savePath: "/downloads" });

      const [byTag] = await client.list({ tag: "hivelive-job1" });
      expect(byTag).toMatchObject({ hash: HASH, name: "Sintel 2010", status: "DOWNLOADING" });
      expect(byTag?.tags).toEqual(["hivelive", "hivelive-job1"]);
      expect(byTag?.contentPath).toBe("/downloads/Sintel 2010");

      await client.pause([HASH]);
      expect((await client.list({ hashes: [HASH] }))[0]?.status).toBe("PAUSED");

      await client.resume([HASH]);
      expect((await client.list({ hashes: [HASH] }))[0]?.status).toBe("DOWNLOADING");

      await client.remove([HASH], false);
      expect(await client.list({ hashes: [HASH] })).toEqual([]);
    });

    it("re-logs in when the session expires", async () => {
      const fresh = new QBittorrentClient({ baseUrl: mock.url, username: "admin", password: "adminadmin" });
      await fresh.test();
      // Simulate qBittorrent forgetting the session.
      (fresh as unknown as { sid: string }).sid = "expired";
      expect((await fresh.test()).version).toMatch(/^v5/);
    });
  });
}

describe("QBittorrentClient errors", () => {
  it("explains wrong credentials and unreachable hosts", async () => {
    const mock = await startMockQbittorrent();
    try {
      const wrong = new QBittorrentClient({ baseUrl: mock.url, username: "admin", password: "nope" });
      await expect(wrong.test()).rejects.toThrow(/rejected the username or password/);

      const noCreds = new QBittorrentClient({ baseUrl: mock.url });
      await expect(noCreds.test()).rejects.toThrow(/requires a username and password/);
    } finally {
      await mock.close();
    }
    const down = new QBittorrentClient({ baseUrl: "http://127.0.0.1:1" });
    await expect(down.test()).rejects.toBeInstanceOf(TorrentClientError);
    await expect(down.test()).rejects.toThrow(/Couldn't connect/);
  });

  it("works without credentials when qBittorrent bypasses auth", async () => {
    const mock = await startMockQbittorrent({ username: null });
    try {
      expect((await new QBittorrentClient({ baseUrl: mock.url }).test()).version).toMatch(/^v5/);
    } finally {
      await mock.close();
    }
  });
});
