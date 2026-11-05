import { z } from "zod";
import { languageName } from "./subtitles.js";

// ---- What's inside a file (from ffprobe) ----

export interface ProbeVideo {
  index: number;
  codec: string; // ffprobe codec_name: h264, hevc, av1, vp9, mpeg4, ...
  profile: string | null;
  width: number;
  height: number;
  bitDepth: number;
}

export interface ProbeAudio {
  index: number; // stream index in the file
  codec: string; // aac, ac3, eac3, dts, opus, flac, mp3, truehd, ...
  channels: number;
  language: string | null; // ISO 639-1 when known
  title: string | null;
  isDefault: boolean;
}

export interface ProbeSubtitle {
  index: number;
  codec: string; // subrip, ass, webvtt, mov_text, hdmv_pgs_subtitle, dvd_subtitle, ...
  language: string | null;
  title: string | null;
  forced: boolean;
  isDefault: boolean;
}

export interface MediaProbe {
  /** ffprobe format_name, e.g. "matroska,webm" or "mov,mp4,m4a,3gp,3g2,mj2". */
  format: string;
  durationSecs: number | null;
  video: ProbeVideo | null;
  audio: ProbeAudio[];
  subtitles: ProbeSubtitle[];
}

/** Subtitle codecs we can turn into WebVTT; image-based ones (PGS, VobSub) would need burning in. */
export const TEXT_SUBTITLE_CODECS = ["subrip", "ass", "ssa", "webvtt", "mov_text", "text"];

// ---- What the browser can play (sent by the player) ----

export const VIDEO_FAMILIES = ["h264", "hevc", "hevc10", "av1", "av110", "vp9", "vp8"] as const;
export const AUDIO_FAMILIES = ["aac", "mp3", "opus", "flac", "ac3", "eac3", "vorbis"] as const;
export type VideoFamily = (typeof VIDEO_FAMILIES)[number];
export type AudioFamily = (typeof AUDIO_FAMILIES)[number];
type Family = VideoFamily | AudioFamily;

/**
 * Codec strings the browser is asked about. "mse" = playable through Media Source Extensions (hls.js),
 * "mp4"/"webm" = playable directly by <video> from that container.
 */
export const CODEC_PROBES: Record<Family, { mse: string; direct: { container: "mp4" | "webm"; codecs: string } }> = {
  h264: { mse: 'video/mp4; codecs="avc1.640029"', direct: { container: "mp4", codecs: "avc1.640029" } },
  hevc: { mse: 'video/mp4; codecs="hvc1.1.6.L120.90"', direct: { container: "mp4", codecs: "hvc1.1.6.L120.90" } },
  hevc10: { mse: 'video/mp4; codecs="hvc1.2.4.L120.90"', direct: { container: "mp4", codecs: "hvc1.2.4.L120.90" } },
  av1: { mse: 'video/mp4; codecs="av01.0.08M.08"', direct: { container: "mp4", codecs: "av01.0.08M.08" } },
  av110: { mse: 'video/mp4; codecs="av01.0.08M.10"', direct: { container: "mp4", codecs: "av01.0.08M.10" } },
  vp9: { mse: 'video/mp4; codecs="vp09.00.10.08"', direct: { container: "webm", codecs: "vp9" } },
  vp8: { mse: 'video/webm; codecs="vp8"', direct: { container: "webm", codecs: "vp8" } },
  aac: { mse: 'audio/mp4; codecs="mp4a.40.2"', direct: { container: "mp4", codecs: "mp4a.40.2" } },
  mp3: { mse: 'audio/mp4; codecs="mp4a.6B"', direct: { container: "mp4", codecs: "mp4a.6B" } },
  opus: { mse: 'audio/mp4; codecs="opus"', direct: { container: "webm", codecs: "opus" } },
  flac: { mse: 'audio/mp4; codecs="flac"', direct: { container: "mp4", codecs: "flac" } },
  ac3: { mse: 'audio/mp4; codecs="ac-3"', direct: { container: "mp4", codecs: "ac-3" } },
  eac3: { mse: 'audio/mp4; codecs="ec-3"', direct: { container: "mp4", codecs: "ec-3" } },
  vorbis: { mse: 'audio/webm; codecs="vorbis"', direct: { container: "webm", codecs: "vorbis" } },
};

export interface BrowserCaps {
  /** Families playable through MSE (hls.js). */
  mse: Family[];
  /** Families playable directly, by container. */
  mp4: Family[];
  webm: Family[];
  /** Safari/iOS: native HLS instead of hls.js. */
  nativeHls: boolean;
}

/** Query-string form: "mse=h264,aac&mp4=h264,aac&webm=vp9,opus&hls=1". */
export const capsQuerySchema = z.object({
  mse: z.string().max(300).default(""),
  mp4: z.string().max(300).default(""),
  webm: z.string().max(300).default(""),
  hls: z.enum(["0", "1"]).default("0"),
});

const ALL_FAMILIES = new Set<string>([...VIDEO_FAMILIES, ...AUDIO_FAMILIES]);
const familyList = (s: string) => s.split(",").filter((f): f is Family => ALL_FAMILIES.has(f));

export function parseCaps(q: z.output<typeof capsQuerySchema>): BrowserCaps {
  return { mse: familyList(q.mse), mp4: familyList(q.mp4), webm: familyList(q.webm), nativeHls: q.hls === "1" };
}

export function capsToQuery(c: BrowserCaps): string {
  return new URLSearchParams({ mse: c.mse.join(","), mp4: c.mp4.join(","), webm: c.webm.join(","), hls: c.nativeHls ? "1" : "0" }).toString();
}

/** Which browser family a probed video stream needs, or null if no browser plays it (MPEG-2, Xvid, 10-bit H.264...). */
export function videoFamily(v: ProbeVideo): VideoFamily | null {
  switch (v.codec) {
    case "h264":
      // High 10 / 4:2:2 / 4:4:4 H.264 isn't decodable by browsers.
      return v.bitDepth > 8 || /high 10|4:2:2|4:4:4/i.test(v.profile ?? "") ? null : "h264";
    case "hevc":
      return v.bitDepth > 8 ? "hevc10" : "hevc";
    case "av1":
      return v.bitDepth > 8 ? "av110" : "av1";
    case "vp9":
      return v.bitDepth > 8 ? null : "vp9";
    case "vp8":
      return "vp8";
    default:
      return null;
  }
}

export function audioFamily(a: ProbeAudio): AudioFamily | null {
  const map: Record<string, AudioFamily> = { aac: "aac", mp3: "mp3", opus: "opus", flac: "flac", ac3: "ac3", eac3: "eac3", vorbis: "vorbis" };
  return map[a.codec] ?? null;
}

// ---- The decision ----

export type PlaybackMode = "direct" | "remux" | "transcode";

export interface PlaybackDecision {
  mode: PlaybackMode;
  /** Copy the video stream as-is (remux) or re-encode it to H.264 (transcode). */
  video: "copy" | "h264";
  /** Copy the audio stream or convert it to stereo AAC. */
  audio: "copy" | "aac" | "none";
  audioIndex: number | null;
  /** Human-readable reasons, shown in the player's info. */
  reasons: string[];
}

/**
 * By file extension: ffprobe reports "matroska,webm" for both MKV and WebM, so it can't tell them apart.
 * MKV is never treated as direct-playable: browser support is patchy, and remuxing it is cheap.
 */
const containerOf = (extension: string): "mp4" | "webm" | "other" => {
  const ext = extension.toLowerCase();
  if (ext === "mp4" || ext === "m4v" || ext === "mov") return "mp4";
  if (ext === "webm") return "webm";
  return "other";
};

/**
 * Picks the cheapest way to play a file in this browser (blueprint §8.3: transcode only when necessary):
 *   direct    – the browser plays the file as it is (byte-range streaming)
 *   remux     – video copied, container changed to HLS (and audio converted if needed): cheap
 *   transcode – video re-encoded to H.264: CPU-heavy
 * `audioIndex` selects a non-default audio track, which also rules out direct play.
 */
export function decidePlayback(
  probe: MediaProbe,
  caps: BrowserCaps,
  file: { container: string; audioIndex?: number | null },
): PlaybackDecision {
  const { audioIndex } = file;
  const reasons: string[] = [];
  const audioTrack =
    (audioIndex != null ? probe.audio.find((a) => a.index === audioIndex) : undefined) ??
    probe.audio.find((a) => a.isDefault) ??
    probe.audio[0] ??
    null;
  const chosenNonDefault = audioTrack !== null && audioIndex != null && audioTrack !== (probe.audio.find((a) => a.isDefault) ?? probe.audio[0]);

  const vFam = probe.video ? videoFamily(probe.video) : null;
  const aFam = audioTrack ? audioFamily(audioTrack) : null;
  const container = containerOf(file.container);

  // Direct: right container, both codecs playable natively, and the default audio track.
  if (container !== "other" && !chosenNonDefault && probe.video && vFam) {
    const direct = container === "mp4" ? caps.mp4 : caps.webm;
    if (direct.includes(vFam) && (!audioTrack || (aFam && direct.includes(aFam)))) {
      return { mode: "direct", video: "copy", audio: audioTrack ? "copy" : "none", audioIndex: audioTrack?.index ?? null, reasons: ["Plays directly"] };
    }
  }

  const videoCopy = Boolean(vFam && (caps.mse.includes(vFam) || (caps.nativeHls && (vFam === "h264" || vFam === "hevc" || vFam === "hevc10"))));
  if (!probe.video) reasons.push("No video stream");
  else if (!videoCopy) reasons.push(`Video (${probe.video.codec}${probe.video.bitDepth > 8 ? `, ${probe.video.bitDepth}-bit` : ""}) isn't supported by this browser`);
  if (container === "other") reasons.push(`${file.container.toUpperCase()} files can't be played directly`);
  if (chosenNonDefault) reasons.push("Switching audio track");

  let audio: PlaybackDecision["audio"] = "none";
  if (audioTrack) {
    const audioCopy = Boolean(aFam && (caps.mse.includes(aFam) || (caps.nativeHls && (aFam === "aac" || aFam === "ac3" || aFam === "eac3"))));
    audio = audioCopy ? "copy" : "aac";
    if (!audioCopy) reasons.push(`Audio (${audioTrack.codec}) is converted to AAC`);
  }
  return {
    mode: videoCopy ? "remux" : "transcode",
    video: videoCopy ? "copy" : "h264",
    audio,
    audioIndex: audioTrack?.index ?? null,
    reasons,
  };
}

// ---- API shapes ----

export interface AudioTrackView {
  index: number;
  label: string;
  language: string | null;
  codec: string;
  channels: number;
  isDefault: boolean;
}

export function audioTrackLabel(a: ProbeAudio): string {
  const lang = a.language ? languageName(a.language) : "Unknown";
  const ch = a.channels >= 6 ? `${a.channels - 1}.1` : a.channels === 2 ? "Stereo" : a.channels === 1 ? "Mono" : `${a.channels}ch`;
  return [a.title && !a.title.toLowerCase().includes(lang.toLowerCase()) ? `${lang} – ${a.title}` : lang, `${a.codec.toUpperCase()} ${ch}`].join(" · ");
}

export const createSessionSchema = capsQuerySchema.extend({
  audioIndex: z.coerce.number().int().min(0).optional(),
  startSecs: z.coerce.number().min(0).max(24 * 3600).default(0),
});

export interface StreamSessionView {
  id: string;
  mode: "remux" | "transcode";
  playlistUrl: string;
  /** Where in the file this session starts; the player adds it to the video's currentTime. */
  startSecs: number;
  reasons: string[];
  /** Video conversions: "NVIDIA NVENC", "Software (libx264)"...; null when the video is copied. */
  encoder: string | null;
}

export interface PlaybackSupport {
  /** Whether FFmpeg is installed and new enough to convert files. */
  conversionAvailable: boolean;
  conversionUnavailableReason: string | null;
  /** Whether video conversions run on a GPU (blueprint §8.3); the player warns about big software conversions. */
  hardwareEncoding: boolean;
}

/** Settings → Playback: FFmpeg and the encoder conversions use. */
export interface HardwareStatusView {
  /** HW_ACCEL as configured: "auto", "none", or a method. */
  setting: string;
  encoder: string;
  hardware: boolean;
  /** Set when the GPU kept failing and HiveLive went back to software. */
  problem: string | null;
  /** Methods "auto" tried and why each wasn't used. */
  tried: Array<{ method: string; error: string }>;
}

export interface PlaybackSettingsView {
  ffmpeg: { available: boolean; version: string | null; problem: string | null };
  conversion: HardwareStatusView | null;
}
