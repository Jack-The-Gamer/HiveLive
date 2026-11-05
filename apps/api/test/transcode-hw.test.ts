import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ffmpegPaths, ffmpegStatus, probeFile, type HwAccel } from "@hivelive/media";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import type { Hardware } from "../src/services/hardware.js";
import { TranscodeManager } from "../src/services/transcode-manager.js";

loadWorkspaceEnv();
const status = await ffmpegStatus();
const dir = mkdtempSync(join(tmpdir(), "hl-hw-"));
const sample = join(dir, "sample.mp4");
const quietLog = { info() {}, warn() {}, error() {} } as unknown as ConstructorParameters<typeof TranscodeManager>[0]["log"];

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(!status.available)("hardware encoding fallback", () => {
  beforeAll(() => {
    execFileSync(ffmpegPaths().ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-t", "3", "-c:v", "libx264", "-pix_fmt", "yuv420p", sample]);
  });

  it("converts in software when the GPU encoder fails, and tells Hardware", async () => {
    const failures: string[] = [];
    // A VA-API device that doesn't exist: fails on every machine.
    const broken: HwAccel = { method: "vaapi", device: join(dir, "no-such-device") };
    const hardware = {
      current: async () => broken,
      failed: (hw: HwAccel, reason: string) => failures.push(`${hw.method}: ${reason}`),
      succeeded: () => {},
    } as unknown as Hardware;
    const manager = new TranscodeManager({ cacheRoot: join(dir, "cache"), maxSessions: 2, log: quietLog, hardware });
    try {
      const probe = await probeFile(sample);
      const view = await manager.create({
        userId: "u",
        mediaFileId: "f",
        path: sample,
        probe,
        decision: { mode: "transcode", video: "h264", audio: "none", audioIndex: null, reasons: ["test"] },
        startSecs: 0,
      });
      expect(view.encoder).toBe("VA-API (Intel/AMD)");
      const playlist = await manager.file(view.id, "index.m3u8", "u");
      expect(playlist.path).toMatch(/index\.m3u8$/);
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatch(/^vaapi: /);
    } finally {
      await manager.closeAll();
    }
  }, 60_000);

  it("leaves copies alone (no encoder)", async () => {
    const manager = new TranscodeManager({
      cacheRoot: join(dir, "cache2"),
      maxSessions: 2,
      log: quietLog,
      hardware: { current: async () => ({ method: "nvenc" }) } as unknown as Hardware,
    });
    try {
      const view = await manager.create({
        userId: "u",
        mediaFileId: "f",
        path: sample,
        probe: await probeFile(sample),
        decision: { mode: "remux", video: "copy", audio: "none", audioIndex: null, reasons: ["test"] },
        startSecs: 0,
      });
      expect(view.encoder).toBeNull();
    } finally {
      await manager.closeAll();
    }
  });
});
