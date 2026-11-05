import type { JobQueue } from "@hivelive/runtime";
import type { MediaFile, Prisma, PrismaClient } from "@hivelive/db";
import { ffmpegStatus, probeFile } from "@hivelive/media";
import type { Hardware } from "./hardware.js";
import {
  audioTrackLabel,
  decidePlayback,
  playabilityOf,
  type BrowserCaps,
  type MediaProbe,
  type PlaybackDecision,
  type PlaybackInfo,
  type PlaybackSettingsView,
  type PlaybackSupport,
  type ProbeJobData,
} from "@hivelive/shared";

/** Probing on demand, playback decisions, and what the player needs to know about a file's streams. */
export class PlaybackService {
  constructor(
    private readonly deps: { prisma: PrismaClient; probeQueue: Pick<JobQueue<ProbeJobData>, "add">; hardware?: Hardware },
  ) {}

  async support(): Promise<PlaybackSupport> {
    const s = await ffmpegStatus();
    const hw = s.available && this.deps.hardware ? await this.deps.hardware.current() : null;
    return { conversionAvailable: s.available, conversionUnavailableReason: s.problem, hardwareEncoding: hw !== null };
  }

  /** Settings → Playback. */
  async settings(): Promise<PlaybackSettingsView> {
    const s = await ffmpegStatus();
    return {
      ffmpeg: { available: s.available, version: s.version, problem: s.problem },
      conversion: s.available && this.deps.hardware ? await this.deps.hardware.status() : null,
    };
  }

  /**
   * The file's probe, probing now if it was never done (e.g. organized before probing existed).
   * Embedded subtitles are left to the background job, since extracting them reads the whole file.
   */
  async probeOf(file: MediaFile): Promise<MediaProbe | null> {
    if (file.probe) return file.probe as unknown as MediaProbe;
    if (!(await ffmpegStatus()).available) return null;
    try {
      const probe = await probeFile(file.path);
      await this.deps.prisma.mediaFile.update({
        where: { id: file.id },
        data: {
          probe: probe as unknown as Prisma.InputJsonValue,
          probedAt: new Date(),
          durationSecs: probe.durationSecs,
          width: probe.video?.width ?? null,
          height: probe.video?.height ?? null,
          videoCodec: probe.video?.codec ?? null,
        },
      });
      await this.deps.probeQueue.add("probe", { mediaFileId: file.id }, { removeOnComplete: 100, removeOnFail: 100 });
      return probe;
    } catch {
      return null; // unreadable file: the player falls back to trying it directly
    }
  }

  mediaView(probe: MediaProbe | null): PlaybackInfo["media"] {
    if (!probe) return null;
    return {
      durationSecs: probe.durationSecs,
      video: probe.video && { codec: probe.video.codec, width: probe.video.width, height: probe.video.height, bitDepth: probe.video.bitDepth },
      audioTracks: probe.audio.map((a) => ({
        index: a.index,
        label: audioTrackLabel(a),
        language: a.language,
        codec: a.codec,
        channels: a.channels,
        isDefault: a.isDefault,
      })),
    };
  }

  /** Without a probe (no FFmpeg), guess from the container: direct for MP4/WebM, otherwise still try direct. */
  decide(file: MediaFile, probe: MediaProbe | null, caps: BrowserCaps, audioIndex?: number | null): PlaybackDecision {
    if (probe) return decidePlayback(probe, caps, { container: file.container, audioIndex });
    const playable = playabilityOf(file.container);
    return {
      mode: "direct",
      video: "copy",
      audio: "copy",
      audioIndex: null,
      reasons: [playable === "yes" ? "Plays directly" : "Couldn't inspect this file; trying to play it directly"],
    };
  }
}
