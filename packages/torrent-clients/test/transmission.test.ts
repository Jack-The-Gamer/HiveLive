import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMockTransmission } from "../../../scripts/mock-transmission.mjs";
import { createTorrentClient, TorrentClientError, TransmissionClient, trStatusToStatus } from "../src/index.js";

const HASH = "d".repeat(40);
const magnet = `magnet:?xt=urn:btih:${HASH}&dn=Sintel%202010`;

describe("trStatusToStatus", () => {
  it("maps Transmission's status codes", () => {
    expect(trStatusToStatus(4, 0.5)).toBe("DOWNLOADING");
    expect(trStatusToStatus(2, 0.2)).toBe("DOWNLOADING"); // checking
    expect(trStatusToStatus(3, 0)).toBe("QUEUED");
    expect(trStatusToStatus(0, 0.5)).toBe("PAUSED");
    expect(trStatusToStatus(0, 1)).toBe("SEEDING"); // finished, then stopped
    expect(trStatusToStatus(6, 1)).toBe("SEEDING");
    expect(trStatusToStatus(4, 0.5, 2)).toBe("DOWNLOADING"); // a tracker error isn't a failed download
    expect(trStatusToStatus(4, 0.5, 3)).toBe("FAILED"); // a local error (disk full...) is
  });
});

for (const rpcVersion of [16, 17]) {
  describe(`TransmissionClient against RPC ${rpcVersion}`, () => {
    let mock: Awaited<ReturnType<typeof startMockTransmission>>;
    let client: TransmissionClient;

    beforeAll(async () => {
      mock = await startMockTransmission({ durationMs: 60_000, rpcVersion });
      client = new TransmissionClient({ baseUrl: mock.url, username: "admin", password: "adminadmin" });
    });
    afterAll(() => mock.close());

    it("gets a session id and reports the version", async () => {
      expect(await client.test()).toEqual({ version: "4.0.6 (mock)" });
    });

    it("adds, lists, pauses, resumes and removes torrents, with HiveLive's tags as labels", async () => {
      await client.add({ source: magnet, tags: ["hivelive", "hivelive-job1"], savePath: "/downloads" });

      const [byTag] = await client.list({ tag: "hivelive-job1" });
      expect(byTag).toMatchObject({
        hash: HASH,
        name: "Sintel 2010",
        status: "DOWNLOADING",
        rawState: "downloading",
        contentPath: "/downloads/Sintel 2010",
        tags: ["hivelive", "hivelive-job1"],
      });
      expect(byTag!.downloadSpeed).toBeGreaterThan(0);
      expect(await client.list({ tag: "other" })).toEqual([]);

      await client.pause([HASH]);
      expect((await client.list({ hashes: [HASH] }))[0]).toMatchObject({ status: "PAUSED", downloadSpeed: 0, eta: null });
      await client.resume([HASH]);
      expect((await client.list({ hashes: [HASH] }))[0]!.status).toBe("DOWNLOADING");

      // Adding it again is a duplicate, not an error.
      await expect(client.add({ source: magnet, tags: ["hivelive"] })).resolves.toBeUndefined();

      await client.remove([HASH], false);
      expect(await client.list({ hashes: [HASH] })).toEqual([]);
      expect(await client.list({ hashes: [] })).toEqual([]);
    });

    it("picks up a new session id when Transmission rotates it", async () => {
      mock.rotateSession();
      await expect(client.test()).resolves.toMatchObject({ version: expect.any(String) });
    });
  });
}

describe("TransmissionClient errors", () => {
  let mock: Awaited<ReturnType<typeof startMockTransmission>>;
  beforeAll(async () => {
    mock = await startMockTransmission();
  });
  afterAll(() => mock.close());

  it("explains a wrong password, a missing one, and the wrong URL", async () => {
    await expect(new TransmissionClient({ baseUrl: mock.url, username: "admin", password: "nope" }).test()).rejects.toThrow(
      /rejected the username or password/,
    );
    await expect(new TransmissionClient({ baseUrl: mock.url }).test()).rejects.toThrow(/requires a username and password/);
    await expect(new TransmissionClient({ baseUrl: `${mock.url}/nothing/rpc`, username: "admin", password: "adminadmin" }).test()).rejects.toThrow(/No Transmission RPC/);
    await expect(new TransmissionClient({ baseUrl: "http://127.0.0.1:1" }).test()).rejects.toBeInstanceOf(TorrentClientError);
  });

  it("accepts the web UI address or the RPC address", async () => {
    for (const baseUrl of [mock.url, `${mock.url}/transmission/web`, `${mock.url}/transmission/rpc`]) {
      await expect(createTorrentClient("transmission", { baseUrl, username: "admin", password: "adminadmin" }).test()).resolves.toBeTruthy();
    }
  });

  it("works without authentication, which is Transmission's default", async () => {
    const open = await startMockTransmission({ username: null });
    try {
      await expect(new TransmissionClient({ baseUrl: open.url }).test()).resolves.toBeTruthy();
    } finally {
      await open.close();
    }
  });
});
