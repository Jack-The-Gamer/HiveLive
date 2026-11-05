import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isInside, mapRemotePath } from "../src/node/paths.js";

describe("mapRemotePath", () => {
  const mapping = { remotePath: "/downloads", localPath: join("D:", "Torrents") };

  it("swaps the remote prefix for the local one", () => {
    expect(mapRemotePath("/downloads/Sintel/Sintel.mkv", mapping)).toBe(join("D:", "Torrents", "Sintel", "Sintel.mkv"));
    expect(mapRemotePath("/downloads", mapping)).toBe(join("D:", "Torrents"));
  });

  it("leaves other paths alone", () => {
    expect(mapRemotePath("/downloads-other/x.mkv", mapping)).toBe("/downloads-other/x.mkv");
    expect(mapRemotePath("/media/x.mkv", mapping)).toBe("/media/x.mkv");
    expect(mapRemotePath("/downloads/x.mkv", null)).toBe("/downloads/x.mkv");
  });

  it("handles Windows-style remote paths", () => {
    const win = { remotePath: "C:\\Users\\me\\Downloads", localPath: "/mnt/downloads" };
    expect(mapRemotePath("c:\\users\\me\\Downloads\\Film\\a.mp4", win)).toBe(join("/mnt/downloads", "Film", "a.mp4"));
  });
});

describe("isInside", () => {
  const root = resolve("/media");
  it("accepts paths under the root and rejects escapes", () => {
    expect(isInside(join(root, "Movies", "a.mkv"), root)).toBe(true);
    expect(isInside(root, root)).toBe(true);
    expect(isInside(join(root, "..", "etc", "passwd"), root)).toBe(false);
    expect(isInside(resolve("/media-other/a.mkv"), root)).toBe(false);
  });
});
