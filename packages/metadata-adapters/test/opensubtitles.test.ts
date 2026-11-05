import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MOCK_OPENSUBTITLES_KEY,
  MOCK_OPENSUBTITLES_LOGIN,
  startMockMetadata,
} from "../../../scripts/mock-metadata.mjs";
import { MetadataError, OpenSubtitlesClient, rankSubtitles } from "../src/index.js";

let mock: Awaited<ReturnType<typeof startMockMetadata>>;
const client = (opts: Partial<ConstructorParameters<typeof OpenSubtitlesClient>[0]> = {}) =>
  new OpenSubtitlesClient({ apiKey: MOCK_OPENSUBTITLES_KEY, apiUrl: mock.openSubtitlesApi, minIntervalMs: 0, ...opts });

beforeAll(async () => {
  mock = await startMockMetadata();
});
afterAll(() => mock.close());

describe("OpenSubtitlesClient", () => {
  it("searches with alphabetically sorted parameters (the API redirects otherwise)", async () => {
    const results = await client().search({ languages: ["fr", "en"], moviehash: "0123456789abcdef", tmdbId: 45745 });
    expect(results.map((r) => r.fileId)).toEqual(["1001", "1002", "1003"]);
    expect(results[0]).toMatchObject({ language: "en", hashMatch: true, release: "Mock.Release.Exact.File" });
    expect(results[2]).toMatchObject({ language: "fr", machineTranslated: true });
  });

  it("only reports hash matches when a hash was sent", async () => {
    const results = await client().search({ languages: ["en"], query: "Sintel" });
    expect(results.some((r) => r.hashMatch)).toBe(false);
  });

  it("downloads files, logging in first when an account is set", async () => {
    const bytes = await client(MOCK_OPENSUBTITLES_LOGIN).download("1002");
    expect(new TextDecoder().decode(bytes)).toContain("(Mock subtitle 1002)");
  });

  it("explains a bad key or login", async () => {
    await expect(client({ apiKey: "wrong-key-123" }).test()).rejects.toThrow(/rejected the API key/);
    await expect(client({ username: "mockuser", password: "nope" }).test()).rejects.toThrow(/username or password/);
    await expect(client({ apiUrl: "http://127.0.0.1:1/api/v1" }).test()).rejects.toBeInstanceOf(MetadataError);
  });
});

describe("rankSubtitles", () => {
  const r = (fileId: string, o: { hash?: boolean; machine?: boolean; downloads?: number }) => ({
    fileId,
    language: "en",
    release: fileId,
    downloadCount: o.downloads ?? 0,
    hearingImpaired: false,
    hashMatch: Boolean(o.hash),
    machineTranslated: Boolean(o.machine),
  });

  it("puts exact-file matches first, machine translations last", () => {
    const ranked = rankSubtitles([r("popular-mt", { machine: true, downloads: 9999 }), r("popular", { downloads: 500 }), r("exact", { hash: true, downloads: 1 })]);
    expect(ranked.map((x) => x.fileId)).toEqual(["exact", "popular", "popular-mt"]);
  });
});
