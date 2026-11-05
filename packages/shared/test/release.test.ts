import { describe, expect, it } from "vitest";
import { parseRelease } from "../src/release.js";

describe("parseRelease", () => {
  it.each([
    ["Night.of.the.Living.Dead.1968.1080p.BluRay.x264", "Night of the Living Dead", 1968, "1080p"],
    ["Night of the Living Dead 1968 Restored 2160p HDR", "Night of the Living Dead", 1968, "2160p"],
    ["Big Buck Bunny (2008) [1080p]", "Big Buck Bunny", 2008, "1080p"],
    ["Nosferatu 1922 Restored 1080p", "Nosferatu", 1922, "1080p"],
    ["2001.A.Space.Odyssey.1968.2160p.UHD", "2001 A Space Odyssey", 1968, "2160p"],
    ["1917.2019.1080p.WEB-DL", "1917", 2019, "1080p"],
    ["1917", "1917", null, null],
    ["Blade.Runner.2049.2017.720p", "Blade Runner 2049", 2017, "720p"],
    ["Plan 9 from Outer Space 1957 480p DVDRip", "Plan 9 from Outer Space", 1957, "480p"],
    ["Some.Movie.Without.Year.1080p.WEB", "Some Movie Without Year", null, "1080p"],
  ])("movie %s", (name, title, year, quality) => {
    expect(parseRelease(name)).toMatchObject({ title, year, season: null, episodes: [], quality });
  });

  it.each([
    ["Severance.S01E02.Half.Loop.1080p.WEB.h264", "Severance", 1, [2]],
    ["The.Office.US.S03E10E11.720p", "The Office US", 3, [10, 11]],
    ["Doctor.Who.2005.S01E01.Rose.1080p", "Doctor Who", 1, [1]],
    ["Show Name - 2x05 - Episode Title", "Show Name", 2, [5]],
    ["Severance Season 2 Complete 1080p", "Severance", 2, []],
    ["Severance.S02.1080p.WEB-DL", "Severance", 2, []],
  ])("tv %s", (name, title, season, episodes) => {
    expect(parseRelease(name)).toMatchObject({ title, season, episodes, isAnimeStyle: false });
  });

  it("keeps a show's year", () => {
    expect(parseRelease("Doctor.Who.2005.S01E01.Rose.1080p").year).toBe(2005);
  });

  it.each([
    ["[SubsPlease] Frieren - 05 (1080p) [ABCD1234].mkv", "Frieren", 1, [5]],
    ["[Erai-raws] Spy x Family S2 - 12v2 [1080p]", "Spy x Family", 2, [12]],
  ])("anime %s", (name, title, season, episodes) => {
    expect(parseRelease(name)).toMatchObject({ title, season, episodes, isAnimeStyle: true });
  });

  it("strips the file extension", () => {
    expect(parseRelease("Sintel.2010.1080p.mp4")).toMatchObject({ title: "Sintel", year: 2010 });
  });
});
