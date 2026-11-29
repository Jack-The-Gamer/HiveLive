import { describe, expect, it } from "vitest";
import { buildP2pEntries, magnetFor, normalizeIndexTitle, p2pActive, p2pDisplayTitle, p2pIndexEndpoint } from "../src/p2p-index.js";
import { metadataHash, sealP2pEntry } from "../src/node/p2p-index.js";

const hash = (char: string) => char.repeat(40);

describe("P2P index entries", () => {
  it("names a movie with its year and a single episode with its code", () => {
    const [movie, episode] = buildP2pEntries([
      {
        infoHash: hash("a"),
        title: "The Matrix",
        year: 1999,
        mediaType: "movie",
        tmdbId: 603,
        sizeBytes: 8_000,
        quality: "1080p",
        language: "en",
        season: null,
        episode: null,
        episodeTitle: null,
      },
      {
        infoHash: hash("b"),
        title: "The Office",
        year: 2005,
        mediaType: "tv",
        tmdbId: 2316,
        sizeBytes: 400,
        quality: "720p",
        language: "en",
        season: 1,
        episode: 2,
        episodeTitle: "Diversity Day",
      },
    ]);
    expect(movie).toMatchObject({
      title: "The Matrix (1999)",
      normalizedTitle: "the matrix 1999",
      quality: "1080p",
      tmdbId: 603,
    });
    expect(episode?.title).toBe("The Office S01E02 Diversity Day");
    expect(episode?.normalizedTitle).toContain("s01e02");
    expect(magnetFor(hash("a"), movie!.title)).toBe(`magnet:?xt=urn:btih:${hash("a")}&dn=The%20Matrix%20(1999)`);
  });

  it("collapses a season pack to one season entry and keeps the best quality", () => {
    const [pack] = buildP2pEntries([
      file(hash("c"), { season: 2, episode: 1, quality: "720p", sizeBytes: 100 }),
      file(hash("c"), { season: 2, episode: 2, quality: "1080p", sizeBytes: 900 }),
    ]);
    expect(pack).toMatchObject({ season: 2, episode: null, quality: "1080p", sizeBytes: 900, title: "Example S02" });
  });

  it("ignores infohashes that are not 40 hex characters", () => {
    expect(buildP2pEntries([file("not-a-hash", {})])).toEqual([]);
  });

  it("hashes metadata stably and ignores seeder claims", () => {
    const [draft] = buildP2pEntries([file(hash("d"), { quality: "1080p" })]);
    const sealed = sealP2pEntry(draft!);
    expect(sealed.metadataHash).toBe(metadataHash(draft!));
    expect(sealP2pEntry(draft!).metadataHash).toBe(sealed.metadataHash);
    expect(sealed.metadataHash).toHaveLength(64);
  });

  it("strips punctuation so a search can match the title", () => {
    expect(normalizeIndexTitle("The Matrix: Reloaded!")).toBe("the matrix reloaded");
    expect(p2pDisplayTitle({ title: "Amélie", year: 2001, mediaType: "movie", season: null, episode: null, episodeTitle: null })).toBe(
      "Amélie (2001)",
    );
  });

  it("is off until this HiveLive opts in, and every install uses the same index address", () => {
    expect(p2pActive({ contribute: false })).toBe(false);
    expect(p2pActive({ contribute: true })).toBe(true);
    expect(p2pIndexEndpoint({})).toEqual({ url: null, coordinator: false });
    expect(p2pIndexEndpoint({ P2P_INDEX_URL: "http://index.example:8080/", P2P_INDEX_COORDINATOR: "true" })).toEqual({
      url: "http://index.example:8080",
      coordinator: true,
    });
    expect(() => p2pIndexEndpoint({ P2P_INDEX_URL: "not a url" })).toThrow(/P2P_INDEX_URL/);
  });
});

function file(infoHash: string, over: Partial<Parameters<typeof buildP2pEntries>[0][number]>) {
  return {
    infoHash,
    title: "Example",
    year: 2020,
    mediaType: "tv" as const,
    tmdbId: null,
    sizeBytes: 10,
    quality: null,
    language: null,
    season: 1,
    episode: 1,
    episodeTitle: null,
    ...over,
  };
}
