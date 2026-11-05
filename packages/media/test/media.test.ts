import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decidePlayback, type BrowserCaps } from "@hivelive/shared";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import {
  extractSubtitle,
  ffmpegPaths,
  ffmpegStatus,
  hlsArgs,
  keyframeAtOrBefore,
  parseFfmpegVersion,
  candidatesFor,
  detectHwAccel,
  encoderLabel,
  h264EncodeArgs,
  HW_METHODS,
  parseProbe,
  probeFile,
  startHls,
} from "../src/index.js";

loadWorkspaceEnv(); // FFMPEG_PATH / FFPROBE_PATH from .env

describe("parseFfmpegVersion", () => {
  it.each([
    ["ffmpeg version 5.1.6-0+deb12u1 Copyright (c) 2000-2024", "5.1.6-0+deb12u1", 5],
    ["ffmpeg version n7.1 Copyright", "n7.1", 7],
    ["ffmpeg version 4.4.2-0ubuntu0.22.04.1", "4.4.2-0ubuntu0.22.04.1", 4],
    ["ffmpeg version N-55702-g920046a Copyright", "N-55702-g920046a", null],
  ])("%s", (line, version, major) => {
    expect(parseFfmpegVersion(line)).toEqual({ version, major });
  });
});

describe("parseProbe", () => {
  it("summarises streams, skipping cover art and mapping languages", () => {
    const p = parseProbe({
      format: { format_name: "matroska,webm", duration: "5400.25" },
      streams: [
        { index: 0, codec_type: "video", codec_name: "hevc", profile: "Main 10", width: 3840, height: 2160, pix_fmt: "yuv420p10le" },
        { index: 1, codec_type: "audio", codec_name: "eac3", channels: 6, tags: { language: "eng" }, disposition: { default: 0 } },
        { index: 2, codec_type: "audio", codec_name: "aac", channels: 2, tags: { language: "jpn", title: "Original" }, disposition: { default: 1 } },
        { index: 3, codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng" }, disposition: { forced: 1 } },
        { index: 4, codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
      ],
    });
    expect(p).toMatchObject({ format: "matroska,webm", durationSecs: 5400.25 });
    expect(p.video).toEqual({ index: 0, codec: "hevc", profile: "Main 10", width: 3840, height: 2160, bitDepth: 10 });
    expect(p.audio.map((a) => [a.index, a.language, a.isDefault])).toEqual([
      [1, "en", false],
      [2, "ja", true],
    ]);
    expect(p.subtitles[0]).toMatchObject({ index: 3, codec: "subrip", language: "en", forced: true });
  });

  it("treats the first audio track as default when none is flagged", () => {
    const p = parseProbe({ streams: [{ index: 0, codec_type: "audio", codec_name: "aac" }, { index: 1, codec_type: "audio", codec_name: "ac3" }] });
    expect(p.audio.map((a) => a.isDefault)).toEqual([true, false]);
    expect(p.video).toBeNull();
  });
});

describe("hlsArgs", () => {
  const base = { input: "/m/in.mkv", outDir: "/t/s1", video: { index: 0, codec: "hevc", profile: "Main", width: 1920, height: 1080, bitDepth: 8 } };

  it("copies video (with the hvc1 tag for HEVC) and converts audio when asked", () => {
    const a = hlsArgs({ ...base, startSecs: 0, decision: { video: "copy", audio: "aac", audioIndex: 2 } });
    expect(a.join(" ")).toContain("-map 0:0 -map 0:2 -c:v copy -tag:v hvc1 -c:a aac -ac 2");
    expect(a).not.toContain("-ss");
    expect(a.slice(-1)[0]).toBe("/t/s1/index.m3u8");
  });

  it("transcodes to 8-bit H.264 capped at 1080p, seeking before the input", () => {
    const a = hlsArgs({ ...base, startSecs: 754.5, decision: { video: "h264", audio: "copy", audioIndex: 1 } });
    expect(a.slice(a.indexOf("-ss"), a.indexOf("-ss") + 4)).toEqual(["-ss", "754.500", "-i", "/m/in.mkv"]);
    expect(a.join(" ")).toMatch(/-vf scale='min\(1920,iw\)':-2,format=yuv420p -c:v libx264 -preset veryfast -crf 21/);
    expect(a.join(" ")).toContain("-force_key_frames expr:gte(t,n_forced*4)");
    expect(a).toContain("fmp4");
  });

  it("puts hardware decoding before the input and uses the GPU encoder", () => {
    const nvenc = hlsArgs({ ...base, startSecs: 10, decision: { video: "h264", audio: "aac", audioIndex: 1 }, hw: { method: "nvenc" } });
    expect(nvenc.slice(nvenc.indexOf("-hwaccel"), nvenc.indexOf("-hwaccel") + 6)).toEqual(["-hwaccel", "cuda", "-ss", "10.000", "-i", "/m/in.mkv"]);
    expect(nvenc.join(" ")).toContain("-c:v h264_nvenc -preset p4");

    const vaapi = hlsArgs({ ...base, startSecs: 0, decision: { video: "h264", audio: "aac", audioIndex: 1 }, hw: { method: "vaapi", device: "/dev/dri/renderD129" } });
    expect(vaapi.join(" ")).toContain("-init_hw_device vaapi=hl:/dev/dri/renderD129 -hwaccel vaapi -hwaccel_device hl -filter_hw_device hl -i");
    expect(vaapi.join(" ")).toContain("format=nv12,hwupload -c:v h264_vaapi");

    // Copying video never touches the GPU.
    const copy = hlsArgs({ ...base, startSecs: 0, decision: { video: "copy", audio: "aac", audioIndex: 1 }, hw: { method: "nvenc" } });
    expect(copy).not.toContain("-hwaccel");
  });

  it("has a recipe for every method, each 8-bit and capped at 1080p", () => {
    for (const method of HW_METHODS) {
      const a = h264EncodeArgs({ method }, 96);
      expect(a.filter, method).toMatch(/^scale='min\(1920,iw\)':-2,format=(yuv420p|nv12)/);
      expect(a.output.join(" "), method).toContain("-g 96");
      expect(a.output[1], method).toMatch(/^h264_/);
    }
    expect(encoderLabel(null)).toBe("Software (libx264)");
    expect(candidatesFor("darwin")).toEqual(["videotoolbox"]);
    expect(candidatesFor("linux")).toEqual(["nvenc", "vaapi", "qsv"]);
  });
});

// ---- Real FFmpeg (skipped where FFmpeg 4.4+ isn't installed) ----

const status = await ffmpegStatus();
const dir = mkdtempSync(join(tmpdir(), "hl-media-"));
const sample = join(dir, "sample.mkv");
const caps: BrowserCaps = { mse: ["h264", "aac"], mp4: ["h264", "aac"], webm: [], nativeHls: false };

afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function waitFor(path: string, ms = 20_000) {
  const until = Date.now() + ms;
  while (!existsSync(path)) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${path}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

describe.skipIf(!status.available)(`with FFmpeg ${status.version ?? "(not installed)"}`, () => {
  it("detects a working hardware encoder, or settles on software", async () => {
    const found = await detectHwAccel("auto");
    // Whatever this machine has: a method that passed its test encode, or null with a reason for each candidate.
    if (found.hw) expect(HW_METHODS).toContain(found.hw.method);
    else expect(found.tried.map((t) => t.method)).toEqual(candidatesFor(process.platform));
    expect(await detectHwAccel("none")).toEqual({ hw: null, tried: [] });
  }, 90_000);

  beforeAll(() => {
    // 6 s test card: H.264 video (a keyframe every 2 s), AC-3 English + AAC Japanese audio, and an embedded English SRT.
    const srt = join(dir, "in.srt");
    writeFileSync(srt, "1\n00:00:01,000 --> 00:00:03,000\nEmbedded line\n");
    const { ffmpeg } = ffmpegPaths();
    execFileSync(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=6",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
      "-f", "lavfi", "-i", "sine=frequency=880:duration=6",
      "-i", srt,
      "-map", "0:v", "-map", "1:a", "-map", "2:a", "-map", "3:s",
      "-c:v", "libx264", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a:0", "ac3", "-c:a:1", "aac", "-c:s", "srt",
      "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn", "-metadata:s:s:0", "language=eng",
      sample,
    ]);
  });

  it("probes a real file", async () => {
    const p = await probeFile(sample);
    expect(p.video).toMatchObject({ codec: "h264", width: 640, height: 360, bitDepth: 8 });
    expect(p.audio.map((a) => [a.codec, a.language])).toEqual([
      ["ac3", "en"],
      ["aac", "ja"],
    ]);
    expect(p.subtitles).toEqual([expect.objectContaining({ codec: "subrip", language: "en" })]);
    expect(p.durationSecs).toBeGreaterThan(5.5);
  });

  it("extracts an embedded subtitle as WebVTT", async () => {
    const p = await probeFile(sample);
    const out = join(dir, "sub.vtt");
    await extractSubtitle(sample, p.subtitles[0]!.index, out);
    // Within a few ms of 1 s → 3 s (the muxer shifts everything by the audio priming delay).
    expect(readFileSync(out, "utf8")).toMatch(/^WEBVTT[\s\S]*00:01\.0\d\d --> 00:03\.0\d\d[\s\S]*Embedded line/);
  });

  it("finds the keyframe a copied stream really starts at", async () => {
    const p = await probeFile(sample);
    // Keyframes every 2 s: asking for 3 s lands on 2 s; transcodes can start exactly anywhere.
    expect(await keyframeAtOrBefore(sample, 3, p.video!.index)).toBeCloseTo(2, 1);
    expect(await keyframeAtOrBefore(sample, 0, p.video!.index)).toBe(0);
  });

  it.each(["remux", "transcode"] as const)("writes a growing HLS playlist (%s)", async (mode) => {
    const p = await probeFile(sample);
    const decision = mode === "remux" ? decidePlayback(p, caps, { container: "mkv" }) : { video: "h264" as const, audio: "aac" as const, audioIndex: p.audio[1]!.index };
    if (mode === "remux") expect(decision).toMatchObject({ video: "copy", audio: "aac" }); // AC-3 → AAC
    const outDir = join(dir, `hls-${mode}`);
    // Asked for 3 s: a copy starts at the 2 s keyframe, a transcode at exactly 3 s.
    const proc = await startHls({ input: sample, outDir, startSecs: 3, decision, video: p.video });
    const exited = new Promise<number | null>((r) => proc.on("exit", r));
    await waitFor(join(outDir, "index.m3u8"));
    expect(await exited).toBe(0);
    const playlist = readFileSync(join(outDir, "index.m3u8"), "utf8");
    expect(playlist).toMatch(/#EXT-X-PLAYLIST-TYPE:EVENT[\s\S]*#EXT-X-MAP:URI="init.mp4"[\s\S]*seg_00000\.m4s[\s\S]*#EXT-X-ENDLIST/);
    expect(readdirSync(outDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    const total = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].reduce((s, m) => s + Number(m[1]), 0);
    expect(total).toBeCloseTo(mode === "remux" ? 4 : 3, 0);
  }, 60_000);

  it("lands on the right keyframe when seeking a little past it (FFmpeg seeks ~0.13 s early)", async () => {
    const p = await probeFile(sample);
    const keyframe = await keyframeAtOrBefore(sample, 4.5, p.video!.index); // ≈ 4 s
    const decision = decidePlayback(p, caps, { container: "mkv" });
    const outDir = join(dir, "hls-keyframe");
    const proc = await startHls({ input: sample, outDir, startSecs: keyframe + 0.2, decision, video: p.video });
    expect(await new Promise((r) => proc.on("exit", r))).toBe(0);
    const playlist = readFileSync(join(outDir, "index.m3u8"), "utf8");
    const total = [...playlist.matchAll(/#EXTINF:([\d.]+)/g)].reduce((s, m) => s + Number(m[1]), 0);
    expect(total).toBeCloseTo(6 - keyframe, 0); // from the 4 s keyframe, not the 2 s one
  }, 60_000);
});
