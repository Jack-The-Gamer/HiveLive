import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { detectSubtitleFile, type MediaProbe } from "@hivelive/shared";
import { ffmpegPaths, type FfmpegPaths } from "./ffmpeg.js";

const run = promisify(execFile);

interface FfStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  bits_per_raw_sample?: string;
  channels?: number;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
}
interface FfProbe {
  format?: { format_name?: string; duration?: string };
  streams?: FfStream[];
}

/** "eng"/"en"/"English" → "en" (reusing the subtitle file-name rules); unknown → null. */
function language(tags?: Record<string, string>): string | null {
  const raw = tags?.language ?? tags?.LANGUAGE;
  if (!raw || raw === "und") return null;
  const code = detectSubtitleFile(`x.${raw}.srt`).language;
  return code === "und" ? null : code;
}

function bitDepth(s: FfStream): number {
  const raw = Number(s.bits_per_raw_sample);
  if (raw > 0) return raw;
  const m = s.pix_fmt?.match(/p(\d{2})(le|be)?$/); // yuv420p10le → 10
  return m ? Number(m[1]) : 8;
}

/** Turns ffprobe's JSON into HiveLive's MediaProbe (pure, so it's testable without ffmpeg). */
export function parseProbe(json: FfProbe): MediaProbe {
  const streams = json.streams ?? [];
  // Cover art in MKV/MP4 shows up as a single-frame "video" stream; skip it.
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const duration = Number(json.format?.duration);
  return {
    format: json.format?.format_name ?? "unknown",
    durationSecs: Number.isFinite(duration) && duration > 0 ? duration : null,
    video: video
      ? {
          index: video.index,
          codec: video.codec_name ?? "unknown",
          profile: video.profile ?? null,
          width: video.width ?? 0,
          height: video.height ?? 0,
          bitDepth: bitDepth(video),
        }
      : null,
    audio: streams
      .filter((s) => s.codec_type === "audio")
      .map((s, i, all) => ({
        index: s.index,
        codec: s.codec_name ?? "unknown",
        channels: s.channels ?? 2,
        language: language(s.tags),
        title: s.tags?.title ?? null,
        // If nothing is flagged default, the first track is.
        isDefault: s.disposition?.default === 1 || (i === 0 && !all.some((x) => x.disposition?.default === 1)),
      })),
    subtitles: streams
      .filter((s) => s.codec_type === "subtitle")
      .map((s) => ({
        index: s.index,
        codec: s.codec_name ?? "unknown",
        language: language(s.tags),
        title: s.tags?.title ?? null,
        forced: s.disposition?.forced === 1,
        isDefault: s.disposition?.default === 1,
      })),
  };
}

/**
 * Where a copy-mode stream will really start when asked to start at `secs`: FFmpeg can only cut copied
 * video at a keyframe, so it begins at the last keyframe at or before `secs`. The player needs this
 * exact time to show the right position and keep subtitles in sync. Falls back to `secs`.
 */
export async function keyframeAtOrBefore(
  path: string,
  secs: number,
  videoIndex: number,
  paths: FfmpegPaths = ffmpegPaths(),
): Promise<number> {
  if (secs <= 0) return 0;
  try {
    const { stdout } = await run(
      paths.ffprobe,
      ["-v", "error", "-select_streams", String(videoIndex), "-read_intervals", `${secs}%+#1`, "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0", path],
      { timeout: 20_000 },
    );
    // The first packet after the seek is the keyframe FFmpeg lands on, e.g. "2.000000,K__".
    const first = stdout.split("\n").find((l) => l.trim());
    const t = Number(first?.split(",")[0]);
    return Number.isFinite(t) && t >= 0 && t <= secs + 0.001 ? t : secs;
  } catch {
    return secs;
  }
}

export async function probeFile(path: string, paths: FfmpegPaths = ffmpegPaths()): Promise<MediaProbe> {
  const { stdout } = await run(
    paths.ffprobe,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
    { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
  );
  return parseProbe(JSON.parse(stdout) as FfProbe);
}
