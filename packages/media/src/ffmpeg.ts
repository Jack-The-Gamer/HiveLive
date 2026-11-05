import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface FfmpegPaths {
  ffmpeg: string;
  ffprobe: string;
}

/** FFMPEG_PATH / FFPROBE_PATH, or whatever is on PATH. */
export function ffmpegPaths(env: NodeJS.ProcessEnv = process.env): FfmpegPaths {
  return { ffmpeg: env.FFMPEG_PATH || "ffmpeg", ffprobe: env.FFPROBE_PATH || "ffprobe" };
}

export interface FfmpegStatus {
  available: boolean;
  version: string | null;
  /** Why conversion can't be used, in words a user can act on. */
  problem: string | null;
}

const MIN_MAJOR = 4;

/** Parses "ffmpeg version 5.1.6-0+deb12u1 ..." / "ffmpeg version n7.1 ..." / git builds "N-55702-g920046a". */
export function parseFfmpegVersion(firstLine: string): { version: string; major: number | null } | null {
  const m = firstLine.match(/ffmpeg version (\S+)/);
  if (!m) return null;
  const version = m[1]!;
  const numeric = version.match(/^n?(\d+)\.(\d+)/);
  return { version, major: numeric ? Number(numeric[1]) : null };
}

let cached: Promise<FfmpegStatus> | null = null;

/**
 * Checks FFmpeg and ffprobe are installed and new enough (4.4+: fMP4 HLS, -hide_banner, JSON probes).
 * Cached for the life of the process.
 */
export function ffmpegStatus(paths: FfmpegPaths = ffmpegPaths()): Promise<FfmpegStatus> {
  cached ??= (async (): Promise<FfmpegStatus> => {
    let out: string;
    try {
      ({ stdout: out } = await run(paths.ffmpeg, ["-version"], { timeout: 10_000 }));
      await run(paths.ffprobe, ["-version"], { timeout: 10_000 });
    } catch {
      return {
        available: false,
        version: null,
        problem: "FFmpeg isn't installed (or FFMPEG_PATH/FFPROBE_PATH point to the wrong place). Install FFmpeg 5 or newer to play files your browser can't handle.",
      };
    }
    const parsed = parseFfmpegVersion(out.split("\n")[0] ?? "");
    // Git snapshot builds ("N-12345-g...") have no version number; trust them only if they understand modern flags.
    if (parsed?.major == null) {
      try {
        await run(paths.ffmpeg, ["-hide_banner", "-h", "muxer=hls"], { timeout: 10_000 }).then(({ stdout }) => {
          if (!stdout.includes("hls_segment_type")) throw new Error("old");
        });
        return { available: true, version: parsed?.version ?? "unknown", problem: null };
      } catch {
        return { available: false, version: parsed?.version ?? null, problem: `FFmpeg ${parsed?.version ?? ""} is too old. Install FFmpeg 5 or newer.` };
      }
    }
    if (parsed.major < MIN_MAJOR) {
      return { available: false, version: parsed.version, problem: `FFmpeg ${parsed.version} is too old. Install FFmpeg 5 or newer.` };
    }
    return { available: true, version: parsed.version, problem: null };
  })();
  return cached;
}

/** For tests. */
export function resetFfmpegStatus(): void {
  cached = null;
}
