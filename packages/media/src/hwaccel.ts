import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import { ffmpegPaths, type FfmpegPaths } from "./ffmpeg.js";

const run = promisify(execFile);

/**
 * Hardware-accelerated H.264 encoding (blueprint §8.3, Phase 5): an optional set of FFmpeg flags, detected at
 * startup, with software libx264 as the fallback that always works.
 */
export const HW_METHODS = ["nvenc", "qsv", "vaapi", "videotoolbox", "amf"] as const;
export type HwMethod = (typeof HW_METHODS)[number];

export const HW_LABELS: Record<HwMethod, string> = {
  nvenc: "NVIDIA NVENC",
  qsv: "Intel Quick Sync",
  vaapi: "VA-API (Intel/AMD)",
  videotoolbox: "Apple VideoToolbox",
  amf: "AMD AMF",
};

const ENCODERS: Record<HwMethod, string> = {
  nvenc: "h264_nvenc",
  qsv: "h264_qsv",
  vaapi: "h264_vaapi",
  videotoolbox: "h264_videotoolbox",
  amf: "h264_amf",
};

export interface HwAccel {
  method: HwMethod;
  /** VA-API render node, e.g. /dev/dri/renderD128. */
  device?: string;
}

/** HW_ACCEL: "auto" tries what this platform usually has; "none" always uses the CPU. */
export type HwSetting = "auto" | "none" | HwMethod;

export const DEFAULT_VAAPI_DEVICE = "/dev/dri/renderD128";
/** Same cap as software: 4K is converted to 1080p. */
const SCALE = "scale='min(1920,iw)':-2";

export interface EncodeArgs {
  /** Before -i: decoders and devices. */
  input: string[];
  /** The -vf chain. */
  filter: string;
  /** Encoder and rate control. */
  output: string[];
}

/**
 * FFmpeg arguments for an 8-bit H.264 encode capped at 1080p, with a keyframe every `gop` frames.
 * Hardware decoding is requested where it's reliable; FFmpeg falls back to software decoding by itself when
 * the GPU can't decode a codec (e.g. 10-bit H.264 on NVIDIA), and the frames are converted to 8-bit either way.
 */
export function h264EncodeArgs(hw: HwAccel | null, gop: number): EncodeArgs {
  const g = String(gop);
  switch (hw?.method) {
    case "nvenc":
      return {
        input: ["-hwaccel", "cuda"],
        filter: `${SCALE},format=yuv420p`,
        output: ["-c:v", ENCODERS.nvenc, "-preset", "p4", "-rc", "vbr", "-cq", "23", "-b:v", "0", "-maxrate", "12M", "-bufsize", "24M", "-profile:v", "high", "-g", g, "-forced-idr", "1"],
      };
    case "qsv":
      return {
        input: [],
        filter: `${SCALE},format=nv12`,
        output: ["-c:v", ENCODERS.qsv, "-preset", "veryfast", "-global_quality", "23", "-look_ahead", "0", "-profile:v", "high", "-g", g],
      };
    case "vaapi": {
      const device = hw.device ?? DEFAULT_VAAPI_DEVICE;
      return {
        input: ["-init_hw_device", `vaapi=hl:${device}`, "-hwaccel", "vaapi", "-hwaccel_device", "hl", "-filter_hw_device", "hl"],
        filter: `${SCALE},format=nv12,hwupload`,
        output: ["-c:v", ENCODERS.vaapi, "-qp", "23", "-profile:v", "high", "-g", g],
      };
    }
    case "videotoolbox":
      return {
        input: ["-hwaccel", "videotoolbox"],
        filter: `${SCALE},format=yuv420p`,
        output: ["-c:v", ENCODERS.videotoolbox, "-b:v", "8M", "-maxrate", "12M", "-bufsize", "24M", "-profile:v", "high", "-g", g],
      };
    case "amf":
      return {
        input: [],
        filter: `${SCALE},format=yuv420p`,
        output: ["-c:v", ENCODERS.amf, "-quality", "speed", "-rc", "cqp", "-qp_i", "23", "-qp_p", "23", "-profile:v", "high", "-g", g],
      };
    default:
      return {
        input: [],
        filter: `${SCALE},format=yuv420p`,
        output: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-maxrate", "12M", "-bufsize", "24M", "-g", g, "-keyint_min", g, "-sc_threshold", "0"],
      };
  }
}

/** What "auto" tries, in order, on each platform. */
export function candidatesFor(platform: NodeJS.Platform): HwMethod[] {
  if (platform === "darwin") return ["videotoolbox"];
  if (platform === "win32") return ["nvenc", "qsv", "amf"];
  return ["nvenc", "vaapi", "qsv"];
}

export interface HwDetection {
  hw: HwAccel | null;
  /** Why each candidate was skipped, for Settings → Playback. */
  tried: Array<{ method: HwMethod; error: string }>;
}

/** One second of test video through the encoder: the only reliable way to know the driver works. */
async function tryEncode(hw: HwAccel, paths: FfmpegPaths): Promise<void> {
  const args = h264EncodeArgs(hw, 48);
  await run(
    paths.ffmpeg,
    ["-hide_banner", "-v", "error", ...args.input, "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=24", "-t", "1", "-vf", args.filter, ...args.output, "-f", "null", "-"],
    { timeout: 20_000, windowsHide: true },
  );
}

const cache = new Map<string, Promise<HwDetection>>();

/** Picks a hardware encoder that actually works here (cached per setting), or null for software. */
export function detectHwAccel(setting: HwSetting, opts: { device?: string; paths?: FfmpegPaths; platform?: NodeJS.Platform } = {}): Promise<HwDetection> {
  const device = opts.device ?? DEFAULT_VAAPI_DEVICE;
  const key = `${setting}|${device}`;
  let found = cache.get(key);
  if (!found) {
    found = (async (): Promise<HwDetection> => {
      if (setting === "none") return { hw: null, tried: [] };
      const paths = opts.paths ?? ffmpegPaths();
      const candidates = setting === "auto" ? candidatesFor(opts.platform ?? process.platform) : [setting];
      const tried: HwDetection["tried"] = [];
      let encoders = "";
      try {
        encoders = (await run(paths.ffmpeg, ["-hide_banner", "-encoders"], { timeout: 10_000, windowsHide: true })).stdout;
      } catch {
        return { hw: null, tried: candidates.map((method) => ({ method, error: "FFmpeg isn't available" })) };
      }
      for (const method of candidates) {
        if (!encoders.includes(ENCODERS[method])) {
          tried.push({ method, error: `This FFmpeg has no ${ENCODERS[method]} encoder` });
          continue;
        }
        if (method === "vaapi" && !existsSync(device)) {
          tried.push({ method, error: `No ${device} (pass the GPU through to the container)` });
          continue;
        }
        const hw: HwAccel = method === "vaapi" ? { method, device } : { method };
        try {
          await tryEncode(hw, paths);
          return { hw, tried };
        } catch (err) {
          const stderr = String((err as { stderr?: string }).stderr ?? (err as Error).message).trim().split("\n").filter(Boolean);
          tried.push({ method, error: stderr.at(-1)?.slice(0, 200) ?? "The test encode failed" });
        }
      }
      return { hw: null, tried };
    })();
    cache.set(key, found);
  }
  return found;
}

/** For tests. */
export function resetHwAccel(): void {
  cache.clear();
}

export const encoderLabel = (hw: HwAccel | null) => (hw ? HW_LABELS[hw.method] : "Software (libx264)");
