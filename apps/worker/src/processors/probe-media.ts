import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { QueuedJob } from "@hivelive/runtime";
import type { Prisma, PrismaClient } from "@hivelive/db";
import { extractSubtitle, ffmpegStatus, probeFile } from "@hivelive/media";
import { TEXT_SUBTITLE_CODECS, type ProbeJobData } from "@hivelive/shared";

export interface ProbeDeps {
  prisma: PrismaClient;
  /** Embedded subtitles are extracted here (not into the library folders). */
  cacheRoot: string;
  log?: Pick<Console, "info" | "warn">;
}

/**
 * probe-media: reads a file's streams with ffprobe (codecs, audio tracks, length) so the player can decide
 * how to play it, and extracts embedded text subtitles to WebVTT. Image subtitles (PGS/VobSub) are skipped.
 */
export function createProber(deps: ProbeDeps) {
  const { prisma, cacheRoot, log = console } = deps;
  let warned = false;

  async function probe(mediaFileId: string): Promise<void> {
    const status = await ffmpegStatus();
    if (!status.available) {
      if (!warned) log.warn(`Skipping media probing: ${status.problem}`);
      warned = true;
      return;
    }
    const file = await prisma.mediaFile.findUnique({ where: { id: mediaFileId } });
    if (!file) return;

    const info = await probeFile(file.path);
    const firstAudio = info.audio.find((a) => a.isDefault) ?? info.audio[0];
    await prisma.mediaFile.update({
      where: { id: file.id },
      data: {
        probe: info as unknown as Prisma.InputJsonValue,
        probedAt: new Date(),
        durationSecs: info.durationSecs,
        width: info.video?.width ?? null,
        height: info.video?.height ?? null,
        videoCodec: info.video?.codec ?? null,
        audioCodec: firstAudio?.codec ?? null,
      },
    });

    const dir = join(cacheRoot, "subtitles", file.id);
    for (const s of info.subtitles.filter((x) => TEXT_SUBTITLE_CODECS.includes(x.codec))) {
      const out = join(dir, `${s.index}.vtt`);
      if (await prisma.subtitleTrack.findUnique({ where: { path: out } })) continue;
      await mkdir(dir, { recursive: true });
      try {
        await extractSubtitle(file.path, s.index, out);
      } catch (err) {
        log.warn(`Couldn't extract subtitle stream ${s.index} from ${file.path}: ${err instanceof Error ? err.message : err}`);
        continue;
      }
      await prisma.subtitleTrack.create({
        data: {
          mediaFileId: file.id,
          path: out,
          language: s.language ?? "und",
          source: "embedded",
          format: "vtt",
          forced: s.forced,
          hearingImpaired: /sdh|hearing|\bcc\b/i.test(s.title ?? ""),
          externalId: String(s.index),
        },
      });
    }
  }

  return { probe, processor: (job: QueuedJob<ProbeJobData>) => probe(job.data.mediaFileId) };
}
