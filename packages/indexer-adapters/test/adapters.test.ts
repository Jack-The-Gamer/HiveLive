import { describe, expect, it } from "vitest";
import { IndexerError, mapProwlarrRelease, parseTorznab } from "../src/index.js";

const HASH = "a".repeat(40);

const feed = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:torznab="http://torznab.com/schemas/2015/feed">
  <channel>
    <title>Jackett</title>
    <item>
      <title>1917</title>
      <guid>https://tracker.example/t/1</guid>
      <jackettindexer id="example">Example Tracker</jackettindexer>
      <link>http://jackett:9117/dl/example/?jackett_apikey=SECRET&amp;path=abc</link>
      <pubDate>Mon, 03 Nov 2026 10:00:00 +0000</pubDate>
      <size>1500000000</size>
      <enclosure url="http://jackett:9117/dl/example/?jackett_apikey=SECRET&amp;path=abc" length="1500000000" type="application/x-bittorrent" />
      <torznab:attr name="category" value="2000" />
      <torznab:attr name="category" value="2040" />
      <torznab:attr name="seeders" value="42" />
      <torznab:attr name="peers" value="50" />
      <torznab:attr name="infohash" value="${HASH.toUpperCase()}" />
    </item>
    <item>
      <title>Magnet Only 720p</title>
      <guid isPermaLink="false">guid-2</guid>
      <link>magnet:?xt=urn:btih:${"b".repeat(40)}&amp;dn=x</link>
      <torznab:attr name="seeders" value="3" />
    </item>
  </channel>
</rss>`;

describe("parseTorznab", () => {
  it("maps items, keeping numeric titles as strings", () => {
    const [first, second] = parseTorznab(feed);
    expect(first).toMatchObject({
      title: "1917",
      guid: "https://tracker.example/t/1",
      sizeBytes: 1_500_000_000,
      seeders: 42,
      leechers: 8,
      infoHash: HASH,
      categories: [2000, 2040],
      sourceName: "Example Tracker",
      publishedAt: "2026-11-03T10:00:00.000Z",
    });
    expect(first?.downloadUrl).toContain("jackett_apikey");
    expect(first?.magnetUri).toBeUndefined();

    expect(second).toMatchObject({
      guid: "guid-2",
      infoHash: "b".repeat(40),
      seeders: 3,
      leechers: 0,
      downloadUrl: undefined,
    });
    expect(second?.magnetUri).toMatch(/^magnet:/);
  });

  it("returns an empty list for a feed with no items", () => {
    expect(parseTorznab(`<rss><channel><title>x</title></channel></rss>`)).toEqual([]);
  });

  it("surfaces Torznab error responses", () => {
    expect(() => parseTorznab(`<error code="100" description="Invalid API Key" />`)).toThrow(IndexerError);
    expect(() => parseTorznab(`<error code="100" description="Invalid API Key" />`)).toThrow(/Invalid API Key/);
  });

  it("rejects non-Torznab responses", () => {
    expect(() => parseTorznab("<html><body>Login</body></html>")).toThrow(IndexerError);
  });
});

describe("mapProwlarrRelease", () => {
  it("treats an http magnetUrl as a download link", () => {
    const r = mapProwlarrRelease({
      title: "Some Release 1080p",
      size: 2048,
      seeders: 5,
      leechers: 1,
      indexer: "Tracker",
      magnetUrl: "http://prowlarr/1/download?apikey=SECRET",
      categories: [{ id: 2000 }],
    });
    expect(r.magnetUri).toBeUndefined();
    expect(r.downloadUrl).toContain("prowlarr");
    expect(r).toMatchObject({ sizeBytes: 2048, seeders: 5, leechers: 1, sourceName: "Tracker", categories: [2000] });
  });

  it("extracts the info hash from a real magnet", () => {
    const r = mapProwlarrRelease({ title: "x", magnetUrl: `magnet:?xt=urn:btih:${HASH}` });
    expect(r.infoHash).toBe(HASH);
  });
});
