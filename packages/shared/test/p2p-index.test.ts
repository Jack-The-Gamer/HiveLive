import { describe, expect, it } from "vitest";
import { buildP2pEntries, magnetFor, normalizeIndexTitle, p2pDisplayTitle, p2pTargets } from "../src/p2p-index.js";
import { metadataHash, networkKeysMatch, sealP2pEntry } from "../src/node/p2p-index.js";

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

  it("compares network keys without caring which side is longer", () => {
    expect(networkKeysMatch("same-key-same-key", "same-key-same-key")).toBe(true);
    expect(networkKeysMatch("same-key-same-key", "same-key-same-key-no")).toBe(false);
  });

  it("searches a remote coordinator only when one is configured", () => {
    expect(p2pTargets({ contribute: true, acceptRemote: false, coordinatorUrl: null })).toEqual({
      searchLocal: true,
      searchRemote: false,
      publishLocal: true,
      publishRemote: false,
    });
    expect(p2pTargets({ contribute: true, acceptRemote: false, coordinatorUrl: "http://other:8080" })).toMatchObject({
      searchLocal: false,
      searchRemote: true,
      publishRemote: true,
    });
    expect(p2pTargets({ contribute: false, acceptRemote: true, coordinatorUrl: "http://other:8080" })).toMatchObject({
      searchLocal: true,
      publishLocal: true,
    });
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
