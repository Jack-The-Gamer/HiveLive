import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { promisify } from "node:util";
import type { PlaybackDecision, ProbeVideo } from "@hivelive/shared";
import { ffmpegPaths, type FfmpegPaths } from "./ffmpeg.js";

const run = promisify(execFile);

export const SEGMENT_SECONDS = 4;

export interface HlsJob {
  input: string;
  outDir: string;
  startSecs: number;
  decision: Pick<PlaybackDecision, "video" | "audio" | "audioIndex">;
  video: ProbeVideo | null;
  /** Encoder for transcodes: libx264 (software, works everywhere) or a hardware one. */
  encoder?: string;
}

/**
 * FFmpeg arguments for an HLS (fMP4) stream of one file, starting at `startSecs` (blueprint §8.1).
 * Copy where the browser can play the stream; otherwise H.264/AAC. The playlist is an EVENT playlist
 * that grows as segments are written; temp_file means a segment only appears once it's complete.
 */
export function hlsArgs(job: HlsJob): string[] {
  const { decision, video } = job;
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
  // Seek before -i: fast (jumps to the nearest keyframe), and output timestamps start at 0.
  if (job.startSecs > 0) args.push("-ss", job.startSecs.toFixed(3));
  args.push("-i", job.input, "-map", `0:${video?.index ?? "v:0"}`);
  if (decision.audio !== "none" && decision.audioIndex !== null) args.push("-map", `0:${decision.audioIndex}`);

  if (decision.video === "copy") {
    args.push("-c:v", "copy");
    // Browsers need the hvc1 tag for HEVC in MP4/fMP4.
    if (video?.codec === "hevc") args.push("-tag:v", "hvc1");
  } else {
    const gop = String(SEGMENT_SECONDS * 2 * 12); // ~2 keyframes per segment at 24fps, kept fixed for clean segment cuts
    args.push(
      "-c:v", job.encoder ?? "libx264",
      "-preset", "veryfast",
      "-crf", "21",
      "-maxrate", "12M",
      "-bufsize", "24M",
      "-pix_fmt", "yuv420p", // 10-bit sources → 8-bit, which every browser decodes
      // Cap at 1080p: 4K software transcodes are too slow on typical home servers (blueprint §15).
      "-vf", "scale='min(1920,iw)':-2",
      "-g", gop,
      "-keyint_min", gop,
      "-sc_threshold", "0",
      "-force_key_frames", `expr:gte(t,n_forced*${SEGMENT_SECONDS})`,
    );
  }

  if (decision.audio === "copy") args.push("-c:a", "copy");
  else if (decision.audio === "aac") args.push("-c:a", "aac", "-ac", "2", "-b:a", "192k");
  args.push("-sn", "-dn");

  args.push(
    "-f", "hls",
    "-hls_time", String(SEGMENT_SECONDS),
    "-hls_list_size", "0",
    "-hls_playlist_type", "event",
    "-hls_segment_type", "fmp4",
    "-hls_fmp4_init_filename", "init.mp4",
    "-hls_flags", "independent_segments+temp_file",
    "-hls_segment_filename", `${job.outDir}/seg_%05d.m4s`,
    "-start_number", "0",
    `${job.outDir}/index.m3u8`,
  );
  return args;
}

export async function startHls(job: HlsJob, paths: FfmpegPaths = ffmpegPaths()): Promise<ChildProcess> {
  await mkdir(job.outDir, { recursive: true });
  return spawn(paths.ffmpeg, hlsArgs(job), { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
}

/** Extracts one text subtitle stream (SRT/ASS/mov_text/…) as WebVTT. Reads the whole file, so run it in the background. */
export async function extractSubtitle(input: string, streamIndex: number, output: string, paths: FfmpegPaths = ffmpegPaths()) {
  await run(
    paths.ffmpeg,
    ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", input, "-map", `0:${streamIndex}`, "-c:s", "webvtt", "-f", "webvtt", output],
    { timeout: 10 * 60_000, windowsHide: true },
  );
}
