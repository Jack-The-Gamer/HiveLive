import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSubtitleService } from "@hivelive/metadata-adapters";
import { fixedLibraryRoots, SecretBox } from "@hivelive/shared/node";
import type { LibraryItemDetail, PlaybackInfo, SubtitleSearchResult, SubtitleTrackView } from "@hivelive/shared";
import {
  MOCK_OPENSUBTITLES_KEY,
  MOCK_OPENSUBTITLES_LOGIN,
  startMockMetadata,
} from "../../../scripts/mock-metadata.mjs";
import { createTestContext, type TestContext } from "./helpers.js";

const media = mkdtempSync(join(tmpdir(), "hl-subs-media-"));
const SRT = "1\r\n00:00:01,000 --> 00:00:02,500\r\nCafé time.\r\n";

let ctx: TestContext;
let mock: Awaited<ReturnType<typeof startMockMetadata>>;
let admin: { hl_session: string };

beforeAll(async () => {
  mock = await startMockMetadata();
  ctx = await createTestContext({ mediaRoot: media, env: { OPENSUBTITLES_API_URL: mock.openSubtitlesApi } });
});
afterAll(async () => {
  await ctx.close();
  await mock.close();
  rmSync(media, { recursive: true, force: true });
});
beforeEach(async () => {
  await ctx.reset();
  rmSync(join(media, "Movies"), { recursive: true, force: true });
  admin = await ctx.signIn("ADMIN");
});

/** A movie with a real 200 KB file (so it can be hashed) and one local English subtitle. */
async function seedMovie() {
  const video = join(media, "Movies", "Sintel (2010)", "Sintel (2010).mp4");
  mkdirSync(dirname(video), { recursive: true });
  writeFileSync(video, Buffer.alloc(200 * 1024, 7));
  const subPath = join(dirname(video), "Sintel (2010).en.srt");
  writeFileSync(subPath, Buffer.from(SRT, "latin1")); // not UTF-8, like many real SRTs
  const item = await ctx.prisma.libraryItem.create({
    data: {
      type: "MOVIE",
      title: "Sintel",
      year: 2010,
      tmdbId: 45745,
      files: {
        create: {
          path: video,
          sizeBytes: BigInt(200 * 1024),
          container: "mp4",
          subtitles: { create: { path: subPath, language: "en", source: "local" } },
        },
      },
    },
    include: { files: { include: { subtitles: true } } },
  });
  return { item, file: item.files[0]!, track: item.files[0]!.subtitles[0]!, video };
}

const req = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, cookies = admin) =>
  ctx.app.inject({ method, url, payload, cookies });
const configure = (extra: object = {}) =>
  req("PUT", "/api/v1/settings/subtitles", { apiKey: MOCK_OPENSUBTITLES_KEY, languages: ["en", "fr"], autoDownload: false, ...extra });

describe("subtitle tracks", () => {
  it("lists tracks for the player and serves them as WebVTT, with an optional offset", async () => {
    const { file, track } = await seedMovie();
    const info: PlaybackInfo = (await req("GET", `/api/v1/library/files/${file.id}/playback`)).json();
    expect(info.subtitles).toEqual([{ id: track.id, language: "en", label: "English", source: "local", hearingImpaired: false, forced: false }]);
    expect(info.subtitleSearchAvailable).toBe(false);
    expect(info.file.subtitleLanguages).toEqual(["en"]);

    const vtt = await req("GET", `/api/v1/stream/${file.id}/subtitles/${track.id}`);
    expect(vtt.headers["content-type"]).toBe("text/vtt; charset=utf-8");
    expect(vtt.body).toBe("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nCafé time.\n");

    const shifted = await req("GET", `/api/v1/stream/${file.id}/subtitles/${track.id}?offset=-500`);
    expect(shifted.body).toContain("00:00:00.500 --> 00:00:02.000");
  });

  it("refuses tracks outside the library folder", async () => {
    const { file, track } = await seedMovie();
    const outside = join(tmpdir(), "hl-outside.srt");
    writeFileSync(outside, SRT);
    await ctx.prisma.subtitleTrack.update({ where: { id: track.id }, data: { path: outside } });
    expect((await req("GET", `/api/v1/stream/${file.id}/subtitles/${track.id}`)).statusCode).toBe(403);
    rmSync(outside);
  });

  it("lets admins delete a track and its file", async () => {
    const { file, track } = await seedMovie();
    const member = await ctx.signIn("MEMBER");
    expect((await req("DELETE", `/api/v1/library/files/${file.id}/subtitles/${track.id}`, undefined, member)).statusCode).toBe(403);
    expect((await req("DELETE", `/api/v1/library/files/${file.id}/subtitles/${track.id}`)).statusCode).toBe(204);
    expect(existsSync(track.path)).toBe(false);
  });
});

describe("OpenSubtitles", () => {
  it("needs a key first, and tests it before saving", async () => {
    const { file } = await seedMovie();
    const res = await req("GET", `/api/v1/library/files/${file.id}/subtitles/search`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe("NO_OPENSUBTITLES_KEY");

    const bad = await req("PUT", "/api/v1/settings/subtitles", { apiKey: "wrong-key-12345", languages: ["en"], autoDownload: false });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.message).toMatch(/rejected the API key/);

    const badLogin = await configure({ username: "mockuser", password: "nope" });
    expect(badLogin.json().error.message).toMatch(/username or password/);

    const ok = await configure(MOCK_OPENSUBTITLES_LOGIN);
    expect(ok.json()).toEqual({ configured: true, username: "mockuser", languages: ["en", "fr"], autoDownload: false });
    expect(ok.body).not.toContain(MOCK_OPENSUBTITLES_KEY);
    expect(ok.body).not.toContain("mockpass");

    // Changing only preferences keeps the saved key and login.
    const prefs = await req("PUT", "/api/v1/settings/subtitles", { languages: ["fr"], autoDownload: true });
    expect(prefs.json()).toMatchObject({ configured: true, username: "mockuser", languages: ["fr"] });
  });

  it("finds subtitles for a file (exact-file matches first) and downloads one next to the video", async () => {
    const { file, video } = await seedMovie();
    await configure();

    const results: SubtitleSearchResult[] = (await req("GET", `/api/v1/library/files/${file.id}/subtitles/search?language=en`)).json();
    expect(results.map((r) => [r.fileId, r.hashMatch])).toEqual([
      ["1001", true],
      ["1002", false],
    ]);

    const dl = await req("POST", `/api/v1/library/files/${file.id}/subtitles`, { fileId: "1001", language: "en" });
    expect(dl.statusCode).toBe(201);
    const track: SubtitleTrackView = dl.json();
    expect(track).toMatchObject({ language: "en", source: "opensubtitles", label: "English" });

    const saved = join(dirname(video), "Sintel (2010).en.os1001.srt");
    expect(readFileSync(saved, "utf8")).toContain("(Mock subtitle 1001)");

    // Same file again: no second download, same track.
    const again = await req("POST", `/api/v1/library/files/${file.id}/subtitles`, { fileId: "1001", language: "en" });
    expect(again.json().id).toBe(track.id);

    const item = await ctx.prisma.mediaFile.findUniqueOrThrow({ where: { id: file.id }, select: { libraryItemId: true } });
    const detail: LibraryItemDetail = (await req("GET", `/api/v1/library/${item.libraryItemId}`)).json();
    expect(detail.files[0]?.subtitleLanguages).toEqual(["en"]);
    expect(await ctx.prisma.subtitleTrack.count()).toBe(2);
  });

  it("auto-downloads the preferred language when enabled", async () => {
    const { item } = await seedMovie();
    await ctx.prisma.subtitleTrack.deleteMany({});
    const service = createSubtitleService({
      prisma: ctx.prisma,
      secrets: new SecretBox(Buffer.alloc(32, 7)), // same test key the app uses
      library: fixedLibraryRoots(media),
      apiUrl: mock.openSubtitlesApi,
      minIntervalMs: 0,
    });

    await configure({ autoDownload: false });
    expect(await service.autoFetch(item.id)).toBe(0);

    await configure({ autoDownload: true });
    expect(await service.autoFetch(item.id)).toBe(1);
    const [track] = await ctx.prisma.subtitleTrack.findMany();
    expect(track).toMatchObject({ language: "en", source: "opensubtitles", externalId: "1001" }); // the exact-file match

    expect(await service.autoFetch(item.id)).toBe(0); // already has English
  });
});
