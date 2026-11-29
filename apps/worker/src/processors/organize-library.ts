import { existsSync } from "node:fs";
import { basename, extname } from "node:path";
import type { QueuedJob } from "@hivelive/runtime";
import type { EventPublisher, LibraryRoots } from "@hivelive/shared/node";
import {
  downloadViewInclude,
  toDownloadView,
  type LibraryItem,
  type MediaType,
  type Prisma,
  type PrismaClient,
} from "@hivelive/db";
import { parseRelease } from "@hivelive/shared";
import { mapRemotePath, publishEvent } from "@hivelive/shared/node";
import { findSubtitleFiles, findVideoFiles, OrganizeError, placeFile, type VideoFile } from "../library/files.js";
import { attachLocalSubtitles } from "../library/subtitles.js";
import { episodePath, moviePath } from "../library/naming.js";

export interface OrganizeJobData {
  downloadJobId: string;
}

export interface OrganizerDeps {
  prisma: PrismaClient;
  events: EventPublisher;
  /** Where files are organized (read for each job: the folder can change in Settings). */
  library: LibraryRoots;
  log?: Pick<Console, "info" | "warn" | "error">;
  /** Called after an item gains files (metadata lookup hooks in here). */
  onOrganized?: (libraryItemId: string) => Promise<void>;
  /** Called with every media file placed, so each can be probed (codecs, tracks, embedded subtitles). */
  onFilesPlaced?: (mediaFileIds: string[]) => Promise<void>;
}

interface Placed {
  file: VideoFile;
  dest: string;
  how: string;
  mediaFileId: string;
}

/**
 * organize-library (blueprint §8.2): moves a finished download into the canonical folder layout
 * and records it in the library. Items only appear once their files are in place (§15).
 */
export function createOrganizer(deps: OrganizerDeps) {
  const { prisma, events, library, log = console } = deps;

  async function setJob(id: string, data: Prisma.DownloadJobUpdateInput) {
    const saved = await prisma.downloadJob.update({ where: { id }, data, include: downloadViewInclude });
    await publishEvent(events, { type: "download:updated", download: toDownloadView(saved) });
  }

  /** Same show/movie added before? Match on type + title (+ year when both sides know it). */
  async function findOrCreateItem(type: MediaType, title: string, year: number | null): Promise<LibraryItem> {
    const candidates = await prisma.libraryItem.findMany({
      where: { type, title: { equals: title, mode: "insensitive" } },
      orderBy: { addedAt: "asc" },
    });
    const match =
      candidates.find((c) => c.year === year) ?? (year === null ? candidates[0] : candidates.find((c) => c.year === null));
    if (match) {
      if (match.year === null && year !== null) return prisma.libraryItem.update({ where: { id: match.id }, data: { year } });
      return match;
    }
    return prisma.libraryItem.create({ data: { type, title, year } });
  }

  function fileRecord(file: VideoFile, dest: string, quality: string | null) {
    return {
      sizeBytes: BigInt(file.sizeBytes),
      container: extname(dest).slice(1).toLowerCase(),
      resolution: parseRelease(basename(file.path)).quality ?? quality,
    };
  }

  async function organizeMovie(title: string, year: number | null, quality: string | null, videos: VideoFile[]) {
    // Multi-file movie torrents are almost always "movie + extras": keep the main (largest) file.
    const main = [...videos].sort((a, b) => b.sizeBytes - a.sizeBytes)[0]!;
    const item = await findOrCreateItem("MOVIE", title, year);
    const dest = moviePath(library.current(), { title: item.title, year: item.year, quality, sourceFile: main.path });
    const how = await placeFile(main.path, dest);
    const data = { libraryItemId: item.id, ...fileRecord(main, dest, quality) };
    const media = await prisma.mediaFile.upsert({ where: { path: dest }, create: { path: dest, ...data }, update: data });
    return { item, placed: [{ file: main, dest, how, mediaFileId: media.id }], skipped: [] as string[] };
  }

  async function organizeEpisodes(
    type: "TV" | "ANIME",
    show: string,
    year: number | null,
    release: ReturnType<typeof parseRelease>,
    videos: VideoFile[],
  ) {
    const item = await findOrCreateItem(type, show, year);
    const placed: Placed[] = [];
    const skipped: string[] = [];

    for (const file of videos) {
      const parsed = parseRelease(basename(file.path));
      // A single-file download can lean on the torrent title (e.g. "Show.S01E02" containing "video.mkv").
      const episodes = parsed.episodes.length ? parsed.episodes : videos.length === 1 ? release.episodes : [];
      const seasonNumber = parsed.episodes.length ? (parsed.season ?? release.season ?? 1) : (release.season ?? 1);
      if (episodes.length === 0) {
        skipped.push(`${basename(file.path)} (no episode number)`);
        continue;
      }

      const season = await prisma.season.upsert({
        where: { libraryItemId_seasonNumber: { libraryItemId: item.id, seasonNumber } },
        create: { libraryItemId: item.id, seasonNumber },
        update: {},
      });
      const episode = await prisma.episode.upsert({
        where: { seasonId_episodeNumber: { seasonId: season.id, episodeNumber: episodes[0]! } },
        create: { seasonId: season.id, episodeNumber: episodes[0]! },
        update: {},
        include: { file: true },
      });

      const dest = episodePath(library.current(), { type, show: item.title, season: seasonNumber, episodes, sourceFile: file.path });
      if (episode.file && episode.file.path !== dest) {
        skipped.push(`${basename(file.path)} (episode already in library)`);
        continue;
      }
      const how = await placeFile(file.path, dest);
      const data = { libraryItemId: item.id, episodeId: episode.id, ...fileRecord(file, dest, release.quality) };
      const media = await prisma.mediaFile.upsert({ where: { path: dest }, create: { path: dest, ...data }, update: data });
      placed.push({ file, dest, how, mediaFileId: media.id });
    }

    if (placed.length === 0) {
      throw new OrganizeError(`Couldn't match any files to episodes: ${skipped.join(", ")}`);
    }
    return { item, placed, skipped };
  }

  async function organize(downloadJobId: string): Promise<void> {
    const job = await prisma.downloadJob.findUnique({ where: { id: downloadJobId } });
    if (!job) return; // removed in the meantime

    try {
      if (!job.downloadedPath) throw new OrganizeError("The download client didn't report where it saved the files");
      await setJob(job.id, { status: "ORGANIZING", errorMessage: null });

      const client = await prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
      const localPath = mapRemotePath(job.downloadedPath, client);
      if (!existsSync(localPath)) {
        throw new OrganizeError(
          `HiveLive can't see the download at ${localPath}. If the download client runs in Docker or on another machine, add a path mapping in Settings → Download client.`,
        );
      }

      const videos = await findVideoFiles(localPath);
      if (videos.length === 0) throw new OrganizeError("No video files found in this download");

      const release = parseRelease(job.title);
      const looksEpisodic =
        release.season !== null || videos.some((v) => parseRelease(basename(v.path)).episodes.length > 0);
      const type: MediaType = release.isAnimeStyle ? "ANIME" : looksEpisodic ? "TV" : "MOVIE";

      const result =
        type === "MOVIE"
          ? await organizeMovie(release.title, release.year, release.quality, videos)
          : await organizeEpisodes(type, release.title, release.year, release, videos);

      for (const p of result.placed) log.info(`Organized (${p.how}) ${p.file.path} → ${p.dest}`);

      // Subtitles that came with the download go next to their video (blueprint §19.2: Title (Year).en.srt).
      const subtitles = await findSubtitleFiles(localPath);
      for (const p of result.placed) {
        await attachLocalSubtitles(prisma, {
          subtitles,
          // A movie's extras aren't organized, so every subtitle belongs to the main file.
          videos: type === "MOVIE" ? [p.file] : videos,
          video: p.file,
          videoDest: p.dest,
          mediaFileId: p.mediaFileId,
        });
      }
      await setJob(job.id, {
        status: "COMPLETE",
        libraryItem: { connect: { id: result.item.id } },
        errorMessage: result.skipped.length ? `Skipped ${result.skipped.join(", ")}` : null,
      });
      await deps.onFilesPlaced?.(result.placed.map((p) => p.mediaFileId));
      await deps.onOrganized?.(result.item.id);
    } catch (err) {
      const message =
        err instanceof OrganizeError ? err.message : `Organizing failed: ${err instanceof Error ? err.message : String(err)}`;
      if (!(err instanceof OrganizeError)) log.error(`organize ${downloadJobId}:`, err);
      await setJob(job.id, { status: "FAILED", errorMessage: message }).catch(() => {});
    }
  }

  return {
    organize,
    processor: (job: QueuedJob<OrganizeJobData>) => organize(job.data.downloadJobId),
  };
}
