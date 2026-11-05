import { describe, expect, it } from "vitest";
import { audioTrackLabel, decidePlayback, type BrowserCaps, type MediaProbe } from "../src/playback.js";

const chrome: BrowserCaps = {
  mse: ["h264", "vp9", "av1", "aac", "mp3", "opus", "flac"],
  mp4: ["h264", "av1", "aac", "mp3", "flac"],
  webm: ["vp9", "vp8", "av1", "opus", "vorbis"],
  nativeHls: false,
};
const edgeWithHevc: BrowserCaps = { ...chrome, mse: [...chrome.mse, "hevc", "hevc10", "ac3", "eac3"] };
const safari: BrowserCaps = { mse: [], mp4: ["h264", "hevc", "aac", "ac3", "eac3"], webm: [], nativeHls: true };

function probe(video: Partial<MediaProbe["video"]> | null, audio: Array<Partial<MediaProbe["audio"][number]>> = [{}]): MediaProbe {
  return {
    format: "matroska,webm",
    durationSecs: 100,
    video: video && { index: 0, codec: "h264", profile: "High", width: 1920, height: 1080, bitDepth: 8, ...video },
    audio: audio.map((a, i) => ({ index: i + 1, codec: "aac", channels: 2, language: null, title: null, isDefault: i === 0, ...a })),
    subtitles: [],
  };
}

describe("decidePlayback", () => {
  it("plays MP4 with H.264/AAC directly", () => {
    expect(decidePlayback(probe({}), chrome, { container: "mp4" }).mode).toBe("direct");
  });

  it("remuxes MKV with browser-friendly codecs (video is copied, cheap)", () => {
    expect(decidePlayback(probe({}), chrome, { container: "mkv" })).toMatchObject({ mode: "remux", video: "copy", audio: "copy" });
  });

  it("converts only the audio when the browser can't play it (AC-3, DTS)", () => {
    const d = decidePlayback(probe({}, [{ codec: "ac3", channels: 6 }]), chrome, { container: "mp4" });
    expect(d).toMatchObject({ mode: "remux", video: "copy", audio: "aac" });
    expect(d.reasons.join()).toMatch(/ac3/);
    expect(decidePlayback(probe({}, [{ codec: "ac3", channels: 6 }]), edgeWithHevc, { container: "mkv" }).audio).toBe("copy");
    expect(decidePlayback(probe({}, [{ codec: "dts" }]), edgeWithHevc, { container: "mkv" }).audio).toBe("aac");
  });

  it("transcodes HEVC for browsers that can't decode it, but not for those that can", () => {
    const hevc = probe({ codec: "hevc", profile: "Main 10", bitDepth: 10 });
    expect(decidePlayback(hevc, chrome, { container: "mkv" })).toMatchObject({ mode: "transcode", video: "h264" });
    expect(decidePlayback(hevc, edgeWithHevc, { container: "mkv" })).toMatchObject({ mode: "remux", video: "copy" });
    expect(decidePlayback(hevc, safari, { container: "mkv" }).mode).toBe("remux"); // native HLS
  });

  it("always transcodes video no browser decodes (10-bit H.264, MPEG-2, Xvid)", () => {
    for (const v of [{ profile: "High 10", bitDepth: 10 }, { codec: "mpeg2video" }, { codec: "mpeg4", profile: "Advanced Simple Profile" }]) {
      expect(decidePlayback(probe(v), edgeWithHevc, { container: "mkv" }).mode).toBe("transcode");
    }
  });

  it("switching to a non-default audio track rules out direct play", () => {
    const twoTracks = probe({}, [{ language: "ja" }, { language: "en" }]);
    expect(decidePlayback(twoTracks, chrome, { container: "mp4" }).mode).toBe("direct");
    const english = decidePlayback(twoTracks, chrome, { container: "mp4", audioIndex: 2 });
    expect(english).toMatchObject({ mode: "remux", audioIndex: 2 });
  });

  it("handles files without audio", () => {
    expect(decidePlayback(probe({}, []), chrome, { container: "mp4" })).toMatchObject({ mode: "direct", audio: "none" });
  });
});

describe("audioTrackLabel", () => {
  it("describes tracks", () => {
    expect(audioTrackLabel({ index: 1, codec: "eac3", channels: 6, language: "en", title: null, isDefault: true })).toBe("English · EAC3 5.1");
    expect(audioTrackLabel({ index: 2, codec: "aac", channels: 2, language: "ja", title: "Commentary", isDefault: false })).toBe(
      "Japanese – Commentary · AAC Stereo",
    );
  });
});
