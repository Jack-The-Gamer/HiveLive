import { existsSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import type { PrismaClient } from "@hivelive/db";
import { detectSubtitleFile, parseRelease } from "@hivelive/shared";
import { placeFile, type VideoFile } from "./files.js";

const stem = (p: string) => basename(p, extname(p)).toLowerCase();

/**
 * Which video a subtitle file belongs to, in a download with several videos:
 * "Ep.S01E02.en.srt" next to "Ep.S01E02.mkv", "Subs/Ep.S01E02/2_English.srt", or matching episode numbers.
 * With a single video, every subtitle belongs to it.
 */
export function subtitleOwner(sub: string, videos: VideoFile[]): VideoFile | null {
  if (videos.length === 1) return videos[0]!;
  const name = basename(sub).toLowerCase();
  const folder = basename(dirname(sub)).toLowerCase();
  const byName = videos.find((v) => name.startsWith(`${stem(v.path)}.`) || folder === stem(v.path));
  if (byName) return byName;
  const eps = parseRelease(basename(sub)).episodes;
  if (eps.length === 0) return null;
  const matches = videos.filter((v) => parseRelease(basename(v.path)).episodes[0] === eps[0]);
  return matches.length === 1 ? matches[0]! : null;
}

/** "…/Sintel (2010) - 1080p.mkv" + English SDH → "…/Sintel (2010) - 1080p.en.sdh.srt" (numbered if taken). */
export function subtitleDestination(
  videoDest: string,
  info: { language: string; hearingImpaired: boolean; forced: boolean },
  ext: string,
  isTaken: (p: string) => boolean,
): string {
  const base = videoDest.slice(0, -extname(videoDest).length);
  const flags = `${info.hearingImpaired ? ".sdh" : ""}${info.forced ? ".forced" : ""}`;
  for (let n = 1; ; n++) {
    const candidate = `${base}.${info.language}${flags}${n > 1 ? `.${n}` : ""}${ext.toLowerCase()}`;
    if (!isTaken(candidate)) return candidate;
  }
}

/** Places a download's own subtitle files next to the organized video and records them. */
export async function attachLocalSubtitles(
  prisma: PrismaClient,
  opts: { subtitles: string[]; videos: VideoFile[]; video: VideoFile; videoDest: string; mediaFileId: string },
): Promise<number> {
  let attached = 0;
  for (const sub of opts.subtitles) {
    if (subtitleOwner(sub, opts.videos) !== opts.video) continue;
    const info = detectSubtitleFile(basename(sub));
    const ext = extname(sub);
    // Re-organizing the same download maps to the same destination, so look for an existing record first.
    const existing = await prisma.subtitleTrack.findFirst({
      where: { mediaFileId: opts.mediaFileId, source: "local", externalId: sub },
    });
    const dest = existing?.path ?? subtitleDestination(opts.videoDest, info, ext, existsSync);
    await placeFile(sub, dest);
    await prisma.subtitleTrack.upsert({
      where: { path: dest },
      create: {
        mediaFileId: opts.mediaFileId,
        path: dest,
        language: info.language,
        hearingImpaired: info.hearingImpaired,
        forced: info.forced,
        format: ext.slice(1).toLowerCase(),
        source: "local",
        externalId: sub, // the original path, so re-runs don't duplicate
      },
      update: {},
    });
    attached++;
  }
  return attached;
}
