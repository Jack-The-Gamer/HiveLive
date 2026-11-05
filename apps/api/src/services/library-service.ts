import { readdir, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, relative } from "node:path";
import type { LibraryItem, MediaFile, Prisma, PrismaClient } from "@hivelive/db";
import {
  playabilityOf,
  type BrowserCaps,
  type CastMember,
  type MetadataProvider,
  type LibraryItemDetail,
  type LibraryItemSummary,
  type LibraryQuery,
  type MediaFileView,
  type PlaybackInfo,
} from "@hivelive/shared";
import { isInside } from "@hivelive/shared/node";
import type { SubtitleService } from "@hivelive/metadata-adapters";
import { HttpError } from "../lib/errors.js";
import { cachedImageUrl } from "./image-cache.js";
import type { PlaybackService } from "./playback-service.js";

type SummaryRow = LibraryItem & {
  files: Pick<MediaFile, "sizeBytes" | "resolution" | "episodeId">[];
  seasons: { _count: { episodes: number } }[];
};

const summaryInclude = {
  files: { select: { sizeBytes: true, resolution: true, episodeId: true } },
  seasons: { select: { _count: { select: { episodes: true } } } },
} as const;

/** Include with media files so views can list their subtitle languages. */
const withSubtitleLanguages = { subtitles: { select: { language: true } } } as const;

export class LibraryService {
  constructor(
    private readonly deps: { prisma: PrismaClient; mediaRoot: string; subtitles: SubtitleService; playback: PlaybackService },
  ) {}

  fileView(f: MediaFile & { subtitles?: { language: string }[] }): MediaFileView {
    return {
      id: f.id,
      fileName: basename(f.path),
      relativePath: relative(this.deps.mediaRoot, f.path),
      sizeBytes: Number(f.sizeBytes),
      container: f.container,
      resolution: f.resolution,
      playable: playabilityOf(f.container),
      subtitleLanguages: [...new Set((f.subtitles ?? []).map((s) => s.language))].sort(),
    };
  }

  private summary(item: SummaryRow): LibraryItemSummary {
    return {
      id: item.id,
      type: item.type,
      title: item.title,
      year: item.year,
      posterUrl: cachedImageUrl(item.posterUrl),
      addedAt: item.addedAt.toISOString(),
      fileCount: item.files.length,
      episodeCount: item.seasons.reduce((n, s) => n + s._count.episodes, 0),
      seasonCount: item.seasons.length,
      totalBytes: item.files.reduce((n, f) => n + Number(f.sizeBytes), 0),
      resolutions: [...new Set(item.files.flatMap((f) => (f.resolution ? [f.resolution] : [])))].sort().reverse(),
      rating: item.rating,
      matchStatus: item.matchStatus,
    };
  }

  async list(query: LibraryQuery & { sort: "added" | "title" | "year" }): Promise<LibraryItemSummary[]> {
    const orderBy: Prisma.LibraryItemOrderByWithRelationInput[] =
      query.sort === "title"
        ? [{ title: "asc" }]
        : query.sort === "year"
          ? [{ year: { sort: "desc", nulls: "last" } }, { title: "asc" }]
          : [{ addedAt: "desc" }];
    const items = await this.deps.prisma.libraryItem.findMany({
      where: {
        type: query.type,
        title: query.q ? { contains: query.q, mode: "insensitive" } : undefined,
        // Only titles whose files actually landed show up (blueprint §15).
        files: { some: {} },
      },
      orderBy,
      include: summaryInclude,
      take: 1000,
    });
    return items.map((i) => this.summary(i));
  }

  async detail(id: string): Promise<LibraryItemDetail> {
    const item = await this.deps.prisma.libraryItem.findUnique({
      where: { id },
      include: {
        ...summaryInclude,
        files: { where: { episodeId: null }, orderBy: { sizeBytes: "desc" }, include: withSubtitleLanguages },
        seasons: {
          orderBy: { seasonNumber: "asc" },
          include: {
            _count: { select: { episodes: true } },
            episodes: { orderBy: { episodeNumber: "asc" }, include: { file: { include: withSubtitleLanguages } } },
          },
        },
      },
    });
    if (!item) throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");

    const allFiles = await this.deps.prisma.mediaFile.findMany({
      where: { libraryItemId: id },
      select: { sizeBytes: true, resolution: true, episodeId: true },
    });
    const provider = item.metadataProvider as MetadataProvider | null;
    const externalUrl =
      provider === "tmdb" && item.tmdbId
        ? `https://www.themoviedb.org/${item.type === "MOVIE" ? "movie" : "tv"}/${item.tmdbId}`
        : provider === "anilist" && item.anilistId
          ? `https://anilist.co/anime/${item.anilistId}`
          : null;
    const cast = Array.isArray(item.cast) ? (item.cast as unknown as CastMember[]) : [];

    return {
      ...this.summary({ ...item, files: allFiles }),
      overview: item.overview,
      originalTitle: item.originalTitle,
      tagline: item.tagline,
      backdropUrl: cachedImageUrl(item.backdropUrl),
      genres: item.genres,
      runtimeMins: item.runtimeMins,
      cast: cast.map((c) => ({ ...c, photoUrl: cachedImageUrl(c.photoUrl) })),
      metadataProvider: provider,
      externalUrl,
      metadataNote: item.metadataNote,
      files: item.files.map((f) => this.fileView(f)),
      seasons: item.seasons.map((s) => ({
        seasonNumber: s.seasonNumber,
        episodes: s.episodes.map((e) => ({
          id: e.id,
          episodeNumber: e.episodeNumber,
          title: e.title,
          overview: e.overview,
          airDate: e.airDate?.toISOString() ?? null,
          stillUrl: cachedImageUrl(e.stillUrl),
          file: e.file ? this.fileView(e.file) : null,
        })),
      })),
    };
  }

  /** A media file that's safe to serve: it exists in the DB and lives inside MEDIA_ROOT. */
  async servableFile(id: string): Promise<MediaFile> {
    const file = await this.deps.prisma.mediaFile.findUnique({ where: { id } });
    if (!file) throw new HttpError(404, "NOT_FOUND", "That file isn't in the library");
    if (!isInside(file.path, this.deps.mediaRoot)) {
      throw new HttpError(403, "OUTSIDE_LIBRARY", "That file is outside the library folder");
    }
    return file;
  }

  /** Everything the player needs. With the browser's capabilities, also how it should play the file. */
  async playback(id: string, caps?: BrowserCaps): Promise<PlaybackInfo> {
    const file = await this.servableFile(id);
    const full = await this.deps.prisma.mediaFile.findUniqueOrThrow({
      where: { id },
      include: { libraryItem: true, episode: { include: { season: true } }, ...withSubtitleLanguages },
    });
    if (!full.libraryItem) throw new HttpError(404, "NOT_FOUND", "That file isn't attached to a title");
    const probe = await this.deps.playback.probeOf(full);
    const [subtitles, settings, support] = await Promise.all([
      this.deps.subtitles.tracks(id),
      this.deps.subtitles.settings(),
      this.deps.playback.support(),
    ]);
    return {
      file: this.fileView(full),
      item: { id: full.libraryItem.id, type: full.libraryItem.type, title: full.libraryItem.title, year: full.libraryItem.year },
      episode: full.episode
        ? { seasonNumber: full.episode.season.seasonNumber, episodeNumber: full.episode.episodeNumber, title: full.episode.title }
        : null,
      subtitles,
      subtitleSearchAvailable: settings.configured,
      preferredLanguages: settings.languages,
      media: this.deps.playback.mediaView(probe),
      decision: caps ? this.deps.playback.decide(full, probe, caps) : null,
      support,
    };
  }

  /**
   * Removes a title. With deleteFiles, also deletes its organized copies, but only inside MEDIA_ROOT,
   * so the download qBittorrent is seeding is never touched.
   */
  async remove(id: string, deleteFiles: boolean): Promise<void> {
    const item = await this.deps.prisma.libraryItem.findUnique({ where: { id }, include: { files: true } });
    if (!item) throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");

    if (deleteFiles) {
      for (const f of item.files) {
        if (!isInside(f.path, this.deps.mediaRoot)) continue;
        await unlink(f.path).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "ENOENT") throw err;
        });
        await this.pruneEmptyDirs(dirname(f.path));
      }
    }
    await this.deps.prisma.libraryItem.delete({ where: { id } });
  }

  /** Removes now-empty folders upward (e.g. Season 01, then the show), stopping below Movies/TV/Anime. */
  private async pruneEmptyDirs(dir: string): Promise<void> {
    let current = dir;
    while (isInside(current, this.deps.mediaRoot) && relative(this.deps.mediaRoot, current).split(/[\\/]/).length > 1) {
      const entries = await readdir(current).catch(() => null);
      if (!entries || entries.length > 0) return;
      await rmdir(current).catch(() => {});
      current = dirname(current);
    }
  }
}
