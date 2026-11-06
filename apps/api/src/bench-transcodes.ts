/**
 * How many videos can this machine convert at once? Runs 1, 2, 3… conversions side by side, with the same
 * encoder and settings playback uses, and reports how fast each one runs compared with watching it. The answer
 * is what MAX_TRANSCODES should be (README → Playback).
 *
 *   pnpm bench:transcodes [--file <video>] [--max 6] [--seconds 15] [--hw auto|none|nvenc|qsv|vaapi|videotoolbox|amf]
 *
 * Without --file it makes a 1080p test video. Real films (and 4K or HEVC sources) are harder to convert than
 * the test pattern, so pass one of yours for a figure you can rely on.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import {
  detectHwAccel,
  encoderLabel,
  ffmpegPaths,
  ffmpegStatus,
  hlsArgs,
  HW_METHODS,
  probeFile,
  type HwAccel,
  type HwSetting,
} from "@hivelive/media";
import type { PlaybackDecision, ProbeVideo } from "@hivelive/shared";
import { loadWorkspaceEnv } from "@hivelive/shared/node";

const run = promisify(execFile);
/** Each conversion needs to run faster than playback, with room for seeking and harder scenes. */
const HEADROOM = 1.5;
const WARMUP_MS = 3_000;

interface Result {
  speeds: number[];
  failures: string[];
}

/** Runs `n` conversions at once for `seconds` and measures each one's speed (1 = as fast as playback). */
async function convertAtOnce(
  n: number,
  seconds: number,
  job: { input: string; video: ProbeVideo; decision: Pick<PlaybackDecision, "video" | "audio" | "audioIndex">; hw: HwAccel | null },
  work: string,
): Promise<Result> {
  const ffmpeg = ffmpegPaths().ffmpeg;
  const procs: Array<{ proc: ChildProcess; outUs: number; exitCode: number | null; stderr: string }> = [];
  for (let i = 0; i < n; i++) {
    const outDir = join(work, `run${n}-${i}`);
    await mkdir(outDir, { recursive: true });
    // Loop the input so short files last the whole measurement; report progress on stdout.
    const args = ["-progress", "pipe:1", "-nostats", "-stream_loop", "-1", ...hlsArgs({ ...job, outDir, startSecs: 0 })];
    const proc = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const entry = { proc, outUs: 0, exitCode: null as number | null, stderr: "" };
    proc.stdout!.on("data", (d: Buffer) => {
      for (const m of d.toString().matchAll(/out_time_(?:us|ms)=(\d+)/g)) entry.outUs = Number(m[1]);
    });
    proc.stderr!.on("data", (d: Buffer) => (entry.stderr = (entry.stderr + d.toString()).slice(-1000)));
    proc.on("exit", (code) => (entry.exitCode = code ?? -1));
    procs.push(entry);
  }

  await new Promise((r) => setTimeout(r, WARMUP_MS));
  const t0 = performance.now();
  const start = procs.map((p) => p.outUs);
  await new Promise((r) => setTimeout(r, seconds * 1000));
  const elapsed = (performance.now() - t0) / 1000;
  const result: Result = { speeds: [], failures: [] };
  procs.forEach((p, i) => {
    if (p.exitCode !== null) result.failures.push(p.stderr.trim().split("\n").at(-1) || `FFmpeg exited with ${p.exitCode}`);
    else result.speeds.push((p.outUs - start[i]!) / 1e6 / elapsed);
  });

  await Promise.all(
    procs.map((p) => (p.exitCode !== null ? undefined : new Promise<void>((r) => (p.proc.once("exit", () => r()), p.proc.kill("SIGKILL"))))),
  );
  return result;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      max: { type: "string", default: "6" },
      seconds: { type: "string", default: "15" },
      hw: { type: "string" },
    },
  });
  loadWorkspaceEnv();
  const max = Number(values.max);
  const seconds = Number(values.seconds);
  const setting = (values.hw ?? process.env.HW_ACCEL ?? "auto") as HwSetting;
  if (!(Number.isInteger(max) && max >= 1) || !(seconds >= 3)) throw new Error("--max must be 1 or more and --seconds 3 or more");
  if (setting !== "auto" && setting !== "none" && !HW_METHODS.includes(setting)) {
    throw new Error(`--hw must be auto, none or one of ${HW_METHODS.join(", ")}`);
  }

  const status = await ffmpegStatus();
  if (!status.available) throw new Error(status.problem ?? "FFmpeg isn't available");
  const paths = ffmpegPaths();
  const work = mkdtempSync(join(tmpdir(), "hivelive-bench-"));
  try {
    // pnpm runs this from apps/api; a relative --file means relative to where the command was typed.
    let input = values.file && resolve(process.env.INIT_CWD ?? process.cwd(), values.file);
    if (!input) {
      input = join(work, "sample.mkv");
      console.log("Making a 20-second 1080p test video…");
      await run(paths.ffmpeg, [
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24:duration=20",
        "-f", "lavfi", "-i", "sine=duration=20",
        "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "ac3",
        input,
      ]);
    }
    const probe = await probeFile(input, paths);
    if (!probe.video) throw new Error(`${input} has no video stream`);
    const audio = probe.audio[0];
    const { hw, tried } = await detectHwAccel(setting, { device: process.env.HW_ACCEL_DEVICE, paths });
    for (const t of tried) console.log(`  (${t.method} not used: ${t.error})`);
    const v = probe.video;
    console.log(`Converting ${v.codec} ${v.width}×${v.height} to H.264 with ${encoderLabel(hw)}, ${seconds} s per step.\n`);

    const job = {
      input,
      video: v,
      decision: { video: "h264" as const, audio: audio ? ("aac" as const) : ("none" as const), audioIndex: audio?.index ?? null },
      hw,
    };
    let fits = 0;
    for (let n = 1; n <= max; n++) {
      const { speeds, failures } = await convertAtOnce(n, seconds, job, work);
      const slowest = speeds.length ? Math.min(...speeds) : 0;
      const ok = failures.length === 0 && slowest >= HEADROOM;
      const line = `${String(n).padStart(2)} at once: slowest ${slowest.toFixed(1)}× playback speed`;
      console.log(`${ok ? "✓" : "✗"} ${line}${failures.length ? `, ${failures.length} failed (${failures[0]})` : ""}`);
      if (!ok) break;
      fits = n;
    }

    console.log(
      fits === 0
        ? `\nThis machine can't convert even one stream of this video comfortably (${HEADROOM}× playback speed). Use hardware encoding, or direct-play-friendly files.`
        : fits === max
          ? `\nAll ${max} kept up. MAX_TRANSCODES=${max} is safe; run with --max ${max + 3} to find the limit.`
          : `\nSet MAX_TRANSCODES=${fits} (each conversion stays above ${HEADROOM}× playback speed).`,
    );
  } finally {
    // Windows keeps files locked for a moment after FFmpeg exits.
    await new Promise((r) => setTimeout(r, 200));
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
