import { describe, expect, it } from "vitest";
import {
  claimedReleaseMismatch,
  groupSearchResults,
  orderEpisodeReleases,
  OWNED_RELEASE_SEEDERS,
  pickEpisodeRelease,
  versionConfidence,
} from "../src/media-entries.js";
import type { EpisodeRelease } from "../src/media-entries.js";
import type { SearchResult } from "../src/search.js";

function result(patch: Partial<SearchResult> & Pick<SearchResult, "title" | "seeders">): SearchResult {
  return {
    id: patch.title,
    sizeBytes: 1_000_000_000,
    leechers: 0,
    indexerName: "P2P Library",
    publishedAt: null,
    quality: null,
    infoHash: patch.title,
    magnetUri: null,
    ...patch,
  };
}

describe("groupSearchResults", () => {
  const night = [
    result({ title: "Night of the Living Dead 1968 1080p BluRay x264", seeders: 40, quality: "1080p", sizeBytes: 1_400_000_000 }),
    result({ title: "Night of the Living Dead 1968 Restored 2160p HDR", seeders: 2, quality: "2160p", sizeBytes: 8_000_000_000 }),
    result({ title: "Night of the Living Dead (1968)", seeders: 12, quality: "720p", sizeBytes: 700_000_000, listedBy: 30 }),
    result({ title: "Night of the Living Dead 1990 1080p", seeders: 8, quality: "1080p" }),
  ];

  it("makes one entry per film and keeps every version", () => {
    const entries = groupSearchResults(night);
    expect(entries.map((entry) => [entry.title, entry.year, entry.versions.length])).toEqual([
      ["Night of the Living Dead", 1968, 3],
      ["Night of the Living Dead", 1990, 1],
    ]);
    expect(entries[0]!.versions.map((version) => version.quality)).toEqual(["1080p", "720p", "2160p"]);
  });

  it("lets a widely listed copy outrank a higher resolution few people have", () => {
    const widelyListed = result({ title: "Doc 2011 720p", seeders: 2, quality: "720p", listedBy: 40 });
    const rare4k = result({ title: "Doc.2011.2160p", seeders: 2, quality: "2160p", listedBy: 2 });
    expect(versionConfidence(widelyListed)).toBeGreaterThan(versionConfidence(rare4k));
    expect(groupSearchResults([rare4k, widelyListed])[0]!.versions.map((version) => version.quality)).toEqual(["720p", "2160p"]);
  });

  it("keeps a release nobody is seeding", () => {
    const entries = groupSearchResults([
      result({ title: "Plan 9 from Outer Space 1957 1080p", seeders: 0, quality: "1080p" }),
      result({ title: "Plan 9 from Outer Space 1957 480p DVDRip", seeders: 0, quality: "480p" }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.versions).toHaveLength(2);
  });

  it("nests a show as seasons, then episodes, then versions", () => {
    const entries = groupSearchResults([
      result({ title: "Pioneer.One.S01E01.720p.WEB", seeders: 5, quality: "720p" }),
      result({ title: "Pioneer.One.S01E01.1080p.WEB", seeders: 20, quality: "1080p" }),
      result({ title: "Pioneer.One.S01E02.720p.WEB", seeders: 9, quality: "720p" }),
      result({ title: "Pioneer One Season 2 Complete 1080p", seeders: 3, quality: "1080p" }),
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ title: "Pioneer One", year: null, versions: [] });
    expect(entries[0]!.seasons.map((season) => season.season)).toEqual([1, 2]);
    expect(entries[0]!.seasons[0]!.episodes.map((episode) => [episode.label, episode.versions.map((version) => version.quality)])).toEqual([
      ["Episode 1", ["1080p", "720p"]],
      ["Episode 2", ["720p"]],
    ]);
    expect(entries[0]!.seasons[1]!.episodes.map((episode) => episode.label)).toEqual(["Full season"]);
  });
});

describe("pickEpisodeRelease", () => {
  const owned = (quality: "720p" | "1080p" | "480p") => ({
    fileId: "file-1",
    infoHash: null,
    title: "Library",
    sizeBytes: 1_000_000_000,
    quality,
    seeders: OWNED_RELEASE_SEEDERS,
    listedBy: OWNED_RELEASE_SEEDERS,
  });
  const remote = (quality: "720p" | "1080p" | "2160p", seeders: number, listedBy = seeders): EpisodeRelease => ({
    fileId: null,
    infoHash: `hash-${quality}-${seeders}`,
    title: `Show S01E02 ${quality}`,
    sizeBytes: 2_000_000_000,
    quality,
    seeders,
    listedBy,
  });

  it("keeps the library file when the higher resolution is barely seeded", () => {
    const picked = pickEpisodeRelease([owned("1080p"), remote("2160p", 2)]);
    expect(picked?.fileId).toBe("file-1");
  });

  it("starts a well seeded higher quality release instead of a lesser library file", () => {
    const picked = pickEpisodeRelease([owned("720p"), remote("1080p", 200)]);
    expect(picked?.infoHash).toBe("hash-1080p-200");
  });

  it("ignores a torrent nobody is seeding when a library file can play", () => {
    const picked = pickEpisodeRelease([remote("2160p", 0, 12), owned("480p")]);
    expect(picked?.fileId).toBe("file-1");
  });

  it("starts nothing when the only releases have no seeders and no file", () => {
    expect(pickEpisodeRelease([remote("1080p", 0)])).toBeNull();
  });

  it("sorts a size that cannot be the claimed picture below one that fits, and a bad play last", () => {
    const tiny = remote("1080p", 500);
    tiny.sizeBytes = 50 * 1024 * 1024;
    const fit = remote("720p", 2);
    fit.sizeBytes = 700 * 1024 * 1024;
    const bad = remote("1080p", 400);
    bad.sortLast = true;
    expect(orderEpisodeReleases([tiny, bad, fit]).map((release) => release.quality ?? release.infoHash)).toEqual(["720p", "1080p", "1080p"]);
    expect(orderEpisodeReleases([tiny, bad, fit])[2]?.sortLast).toBe(true);
  });

  it("treats a real disagreement in picture size or runtime as a mismatch, and a missing measurement as none", () => {
    expect(claimedReleaseMismatch({ quality: "1080p", runtimeSecs: null }, { height: 720, durationSecs: 2400 })).toBe(true);
    expect(claimedReleaseMismatch({ quality: "1080p", runtimeSecs: 2400 }, { height: 1080, durationSecs: 2500 })).toBe(false);
    expect(claimedReleaseMismatch({ quality: "1080p", runtimeSecs: 2400 }, { height: 1080, durationSecs: 600 })).toBe(true);
    expect(claimedReleaseMismatch({ quality: "1080p", runtimeSecs: 2400 }, { height: null, durationSecs: null })).toBe(false);
  });

  it("lists every release that can play, best first, and leaves out an empty swarm", () => {
    const ordered = orderEpisodeReleases([remote("2160p", 0, 12), owned("720p"), remote("1080p", 200)]);
    expect(ordered.map((release) => release.infoHash ?? release.fileId)).toEqual(["hash-1080p-200", "file-1"]);
    expect(pickEpisodeRelease(ordered)?.infoHash).toBe("hash-1080p-200");
  });
});
