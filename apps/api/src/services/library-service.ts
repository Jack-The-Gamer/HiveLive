import { readdir, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, relative } from "node:path";
import type { LibraryItem, MediaFile, Prisma, PrismaClient } from "@hivelive/db";
import type { z } from "zod";
import {
  libraryQuerySchema,
  playabilityOf,
  type BrowserCaps,
  type CastMember,
  type MetadataProvider,
  type LibraryItemDetail,
  type LibraryItemSummary,
  type ItemWatchState,
  type MediaFileView,
  type PlaybackInfo,
} from "@hivelive/shared";
import { isInside, type LibraryRoots } from "@hivelive/shared/node";
import type { SubtitleService } from "@hivelive/metadata-adapters";
import { HttpError } from "../lib/errors.js";
import { cachedImageUrl } from "./image-cache.js";
import type { PlaybackService } from "./playback-service.js";
import type { TrackingService } from "./tracking-service.js";

const NO_WATCH_STATE: ItemWatchState = { status: "unwatched", progress: null, unwatchedEpisodes: 0, favorite: false };

type SummaryRow = LibraryItem & {
  files: (Pick<MediaFile, "sizeBytes" | "resolution" | "episodeId"> & { episode: { seasonId: string } | null })[];
};

/** Counts come from files: followed shows also list episodes you don't have yet. */
const fileSummarySelect = { sizeBytes: true, resolution: true, episodeId: true, episode: { select: { seasonId: true } } } as const;
const summaryInclude = { files: { select: fileSummarySelect } } as const;

/** Include with media files so views can list their subtitle languages. */
const withSubtitleLanguages = { subtitles: { select: { language: true } } } as const;

export class LibraryService {
  constructor(
    private readonly deps: {
      prisma: PrismaClient;
      /** The library folders: files are only served or deleted inside them. */
      library: LibraryRoots;
      subtitles: SubtitleService;
      playback: PlaybackService;
      tracking: TrackingService;
    },
  ) {}

  fileView(f: MediaFile & { subtitles?: { language: string }[] }): MediaFileView {
    return {
      id: f.id,
      fileName: basename(f.path),
      relativePath: relative(this.deps.library.rootOf(f.path) ?? this.deps.library.current(), f.path),
      sizeBytes: Number(f.sizeBytes),
      container: f.container,
      resolution: f.resolution,
      playable: playabilityOf(f.container),
      subtitleLanguages: [...new Set((f.subtitles ?? []).map((s) => s.language))].sort(),
    };
  }

  private summary(item: SummaryRow, watch: ItemWatchState = NO_WATCH_STATE): LibraryItemSummary {
    return {
      id: item.id,
      type: item.type,
      title: item.title,
      year: item.year,
      posterUrl: cachedImageUrl(item.posterUrl),
      addedAt: item.addedAt.toISOString(),
      fileCount: item.files.length,
      episodeCount: new Set(item.files.flatMap((f) => (f.episodeId ? [f.episodeId] : []))).size,
      seasonCount: new Set(item.files.flatMap((f) => (f.episode ? [f.episode.seasonId] : []))).size,
      totalBytes: item.files.reduce((n, f) => n + Number(f.sizeBytes), 0),
      resolutions: [...new Set(item.files.flatMap((f) => (f.resolution ? [f.resolution] : [])))].sort().reverse(),
      rating: item.rating,
      matchStatus: item.matchStatus,
      watch,
    };
  }

  async list(userId: string, query: z.output<typeof libraryQuerySchema>): Promise<LibraryItemSummary[]> {
    const orderBy: Prisma.LibraryItemOrderByWithRelationInput[] =
      query.sort === "title"
        ? [{ title: "asc" }]
        : query.sort === "year"
          ? [{ year: { sort: "desc", nulls: "last" } }, { title: "asc" }]
          : [{ addedAt: "desc" }];
    const items = await this.deps.prisma.libraryItem.findMany({
      where: {
        type: query.type,
        favorites: query.favorites ? { some: { userId } } : undefined,
        title: query.q ? { contains: query.q, mode: "insensitive" } : undefined,
        // Only titles whose files actually landed show up (blueprint §15).
        files: { some: {} },
      },
      orderBy,
      include: summaryInclude,
      take: 1000,
    });
    const states = await this.deps.tracking.states(userId, items);
    return items
      .map((i) => this.summary(i, states.get(i.id)))
      .filter((s) => !query.status || s.watch.status === query.status);
  }

  async detail(id: string, userId: string): Promise<LibraryItemDetail> {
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
      select: fileSummarySelect,
    });
    const provider = item.metadataProvider as MetadataProvider | null;
    const externalUrl =
      provider === "tmdb" && item.tmdbId
        ? `https://www.themoviedb.org/${item.type === "MOVIE" ? "movie" : "tv"}/${item.tmdbId}`
        : provider === "anilist" && item.anilistId
          ? `https://anilist.co/anime/${item.anilistId}`
          : null;
    const cast = Array.isArray(item.cast) ? (item.cast as unknown as CastMember[]) : [];
    const { tracking } = this.deps;
    const episodeIds = item.seasons.flatMap((s) => s.episodes.map((e) => e.id));
    const [states, episodeProgress, progress, nextUp, following] = await Promise.all([
      tracking.states(userId, [item]),
      tracking.episodeProgress(userId, episodeIds),
      item.type === "MOVIE" ? tracking.movieProgress(userId, id) : null,
      item.type === "MOVIE" ? null : tracking.nextUp(userId, id),
      this.deps.prisma.notificationRule.count({ where: { userId, libraryItemId: id } }).then((n) => n > 0),
    ]);

    return {
      ...this.summary({ ...item, files: allFiles }, states.get(id)),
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
          progress: episodeProgress.get(e.id) ?? null,
        })),
      })),
      progress,
      nextUp,
      following,
      airingStatus: item.airingStatus,
    };
  }

  /** A media file that's safe to serve: it exists in the DB and lives inside a library folder. */
  async servableFile(id: string): Promise<MediaFile> {
    const file = await this.deps.prisma.mediaFile.findUnique({ where: { id } });
    if (!file) throw new HttpError(404, "NOT_FOUND", "That file isn't in the library");
    if (!this.deps.library.rootOf(file.path)) {
      throw new HttpError(403, "OUTSIDE_LIBRARY", "That file is outside the library folder");
    }
    return file;
  }

  /** Everything the player needs. With the browser's capabilities, also how it should play the file. */
  async playback(id: string, userId: string, caps?: BrowserCaps): Promise<PlaybackInfo> {
    const file = await this.servableFile(id);
    const full = await this.deps.prisma.mediaFile.findUniqueOrThrow({
      where: { id },
      include: { libraryItem: true, episode: { include: { season: true } }, ...withSubtitleLanguages },
    });
    if (!full.libraryItem) throw new HttpError(404, "NOT_FOUND", "That file isn't attached to a title");
    const probe = await this.deps.playback.probeOf(full);
    const { tracking } = this.deps;
    const [subtitles, settings, support, resume, next] = await Promise.all([
      this.deps.subtitles.tracks(id),
      this.deps.subtitles.settings(),
      this.deps.playback.support(),
      full.episodeId
        ? tracking.episodeProgress(userId, [full.episodeId]).then((m) => m.get(full.episodeId!) ?? null)
        : tracking.movieProgress(userId, full.libraryItem.id),
      full.episodeId ? tracking.episodeAfter(full.episodeId) : null,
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
      resume,
      next: next?.fileId
        ? { fileId: next.fileId, seasonNumber: next.seasonNumber, episodeNumber: next.episodeNumber, title: next.title }
        : null,
    };
  }

  /**
   * Removes a title. With deleteFiles, also deletes its organized copies, but only inside a library folder,
   * so the download qBittorrent is seeding is never touched.
   */
  async remove(id: string, deleteFiles: boolean): Promise<void> {
    const item = await this.deps.prisma.libraryItem.findUnique({ where: { id }, include: { files: true } });
    if (!item) throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");

    if (deleteFiles) {
      for (const f of item.files) {
        if (!this.deps.library.rootOf(f.path)) continue;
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
    const root = this.deps.library.rootOf(dir);
    if (!root) return;
    let current = dir;
    while (isInside(current, root) && relative(root, current).split(/[\\/]/).length > 1) {
      const entries = await readdir(current).catch(() => null);
      if (!entries || entries.length > 0) return;
      await rmdir(current).catch(() => {});
      current = dirname(current);
    }
  }
}
