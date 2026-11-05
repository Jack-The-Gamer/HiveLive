import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { decodeSubtitle, detectSubtitleFile, toWebVtt } from "../src/subtitles.js";
import { movieHash } from "../src/node/movie-hash.js";

const SRT = "﻿1\r\n00:00:01,500 --> 00:00:04,000\r\nHello there.\r\n\r\n2\r\n00:01:02,250 --> 00:01:05,000\r\nSecond line\r\n";

describe("toWebVtt", () => {
  it("converts SRT to WebVTT", () => {
    expect(toWebVtt(SRT)).toBe(
      "WEBVTT\n\n1\n00:00:01.500 --> 00:00:04.000\nHello there.\n\n2\n00:01:02.250 --> 00:01:05.000\nSecond line\n",
    );
  });

  it("shifts cues by an offset", () => {
    const later = toWebVtt(SRT, 2_000);
    expect(later).toContain("00:00:03.500 --> 00:00:06.000");
    expect(later).toContain("00:01:04.250 --> 00:01:07.000");
  });

  it("drops cues that end before zero and starts straddling ones at zero (stream started midway)", () => {
    const earlier = toWebVtt(SRT, -3_000);
    expect(earlier).toContain("00:00:00.000 --> 00:00:01.000"); // 1.5–4.0 s → 0–1 s
    const midway = toWebVtt(SRT, -62_000); // stream starts at 62 s
    expect(midway).not.toContain("Hello there.");
    expect(midway).toBe("WEBVTT\n\n2\n00:00:00.250 --> 00:00:03.000\nSecond line\n");
  });

  it("re-times existing WebVTT without doubling the header", () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000 align:start\nHi\n";
    expect(toWebVtt(vtt, 1_000)).toBe("WEBVTT\n\n00:00:02.000 --> 00:00:03.000 align:start\nHi\n");
  });

  it("reads WebVTT times without hours (as FFmpeg writes them)", () => {
    const vtt = "WEBVTT\n\n00:02.023 --> 00:06.023\nEarly\n\n00:40.023 --> 00:45.023\nLate\n";
    expect(toWebVtt(vtt, -40_023)).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nLate\n");
  });

  it("handles hours over 9 and cue text with arrows-free dashes", () => {
    expect(toWebVtt("1\n10:00:00,000 --> 10:00:01,000\n- Hey\n- Yes")).toContain("10:00:00.000 --> 10:00:01.000\n- Hey\n- Yes");
  });
});

describe("decodeSubtitle", () => {
  it("decodes UTF-8 and falls back to Windows-1252", () => {
    expect(decodeSubtitle(new TextEncoder().encode("Café"))).toBe("Café");
    expect(decodeSubtitle(Uint8Array.from([0x43, 0x61, 0x66, 0xe9]))).toBe("Café");
  });
});

describe("detectSubtitleFile", () => {
  it.each([
    ["Movie.2010.en.srt", "en", false, false],
    ["Movie.2010.eng.srt", "en", false, false],
    ["2_English.srt", "en", false, false],
    ["Movie.en.sdh.srt", "en", true, false],
    ["English (Forced).srt", "en", false, true],
    ["Movie.fre.srt", "fr", false, false],
    ["Spanish.srt", "es", false, false],
    ["Movie.2010.1080p.srt", "und", false, false],
  ])("%s", (name, language, hearingImpaired, forced) => {
    expect(detectSubtitleFile(name)).toEqual({ language, hearingImpaired, forced });
  });
});

describe("movieHash", () => {
  const dir = mkdtempSync(join(tmpdir(), "hl-hash-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("matches OpenSubtitles' algorithm", async () => {
    // 128 KB of zeros: both chunks sum to 0, so the hash is just the size (131072 = 0x20000).
    const zeros = join(dir, "zeros.bin");
    writeFileSync(zeros, Buffer.alloc(128 * 1024));
    expect(await movieHash(zeros)).toBe("0000000000020000");

    // First uint64 = 1, last uint64 = 2 → size + 3.
    const buf = Buffer.alloc(128 * 1024);
    buf.writeBigUInt64LE(1n, 0);
    buf.writeBigUInt64LE(2n, buf.length - 8);
    const marked = join(dir, "marked.bin");
    writeFileSync(marked, buf);
    expect(await movieHash(marked)).toBe("0000000000020003");
  });

  it("returns null for tiny files", async () => {
    const tiny = join(dir, "tiny.bin");
    writeFileSync(tiny, "x");
    expect(await movieHash(tiny)).toBeNull();
  });
});
