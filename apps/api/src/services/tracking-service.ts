import type { KeyValueStore } from "@hivelive/runtime";
import type { PrismaClient, WatchProgress } from "@hivelive/db";
import {
  isResumable,
  RESUME_MIN_SECS,
  WATCHED_FRACTION,
  type ContinueWatchingEntry,
  type ItemWatchState,
  type MediaType,
  type NextUpView,
  type ProgressInput,
  type ProgressView,
} from "@hivelive/shared";
import { publishEvent } from "@hivelive/shared/node";
import { HttpError } from "../lib/errors.js";
import { cachedImageUrl } from "./image-cache.js";

/** Continue Watching looks back this far. */
const CONTINUE_DAYS = 90;
const CONTINUE_LIMIT = 20;

export function progressView(row: Pick<WatchProgress, "positionSecs" | "durationSecs" | "watched" | "updatedAt"> | null | undefined): ProgressView | null {
  if (!row) return null;
  return { positionSecs: row.positionSecs, durationSecs: row.durationSecs, watched: row.watched, updatedAt: row.updatedAt.toISOString() };
}

/** Episodes in watching order: seasons ascending, specials (season 0) last. */
const seasonOrder = (n: number) => (n === 0 ? Number.MAX_SAFE_INTEGER : n);

interface OrderedEpisode {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string | null;
  airDate: Date | null;
  fileId: string | null;
}

/**
 * Watch progress, watched state and favorites, per user (blueprint §5.2 TrackingService). Movies are tracked
 * on the library item, episodes on the episode (blueprint §6: two optional keys on WatchProgress).
 */
export class TrackingService {
  constructor(private readonly deps: { prisma: PrismaClient; kv: KeyValueStore }) {}

  private async publish(userId: string, libraryItemId: string, episodeId: string | null) {
    await publishEvent(this.deps.kv, { type: "watch:updated", userId, libraryItemId, episodeId });
  }

  // ---- writes ----

  /** The player's periodic save. Passing ~90% of the runtime marks it watched. */
  async saveProgress(userId: string, fileId: string, input: ProgressInput): Promise<ProgressView> {
    const { prisma } = this.deps;
    const file = await prisma.mediaFile.findUnique({ where: { id: fileId }, include: { episode: { include: { season: true } } } });
    const libraryItemId = file?.episode?.season.libraryItemId ?? file?.libraryItemId;
    if (!file || !libraryItemId) throw new HttpError(404, "NOT_FOUND", "That file isn't in the library");

    const target = file.episodeId ? { episodeId: file.episodeId } : { libraryItemId };
    const existing = await prisma.watchProgress.findFirst({ where: { userId, ...target } });
    const duration = Math.round(input.durationSecs ?? existing?.durationSecs ?? file.durationSecs ?? 0) || null;
    const position = Math.round(duration ? Math.min(input.positionSecs, duration) : input.positionSecs);
    const finished = duration !== null && position >= duration * WATCHED_FRACTION;
    // Rewatching something you finished keeps it watched.
    const watched = finished || (existing?.watched ?? false);
    const data = {
      positionSecs: position,
      durationSecs: duration,
      watched,
      watchedAt: finished ? new Date() : (existing?.watchedAt ?? null),
    };
    const row = existing
      ? await prisma.watchProgress.update({ where: { id: existing.id }, data })
      : await prisma.watchProgress.create({ data: { userId, ...target, ...data } });
    await this.publish(userId, libraryItemId, file.episodeId);
    return progressView(row)!;
  }

  private async mark(userId: string, target: { libraryItemId: string } | { episodeId: string }, watched: boolean) {
    const { prisma } = this.deps;
    if (!watched) {
      await prisma.watchProgress.deleteMany({ where: { userId, ...target } });
      return;
    }
    const data = { watched: true, positionSecs: 0, watchedAt: new Date() };
    const existing = await prisma.watchProgress.findFirst({ where: { userId, ...target }, select: { id: true } });
    if (existing) await prisma.watchProgress.update({ where: { id: existing.id }, data });
    else await prisma.watchProgress.create({ data: { userId, ...target, ...data } });
  }

  /** Movie: marks it. Show: marks every episode you have or that has aired. */
  async setItemWatched(userId: string, libraryItemId: string, watched: boolean): Promise<void> {
    const item = await this.deps.prisma.libraryItem.findUnique({ where: { id: libraryItemId }, select: { type: true } });
    if (!item) throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");
    if (item.type === "MOVIE") await this.mark(userId, { libraryItemId }, watched);
    else for (const e of await this.watchableEpisodes(libraryItemId)) await this.mark(userId, { episodeId: e.id }, watched);
    await this.publish(userId, libraryItemId, null);
  }

  async setSeasonWatched(userId: string, libraryItemId: string, seasonNumber: number, watched: boolean): Promise<void> {
    const episodes = (await this.watchableEpisodes(libraryItemId)).filter((e) => e.seasonNumber === seasonNumber);
    if (episodes.length === 0) throw new HttpError(404, "NOT_FOUND", "No episodes in that season");
    for (const e of episodes) await this.mark(userId, { episodeId: e.id }, watched);
    await this.publish(userId, libraryItemId, null);
  }

  async setEpisodeWatched(userId: string, episodeId: string, watched: boolean): Promise<void> {
    const episode = await this.deps.prisma.episode.findUnique({ where: { id: episodeId }, include: { season: true } });
    if (!episode) throw new HttpError(404, "NOT_FOUND", "That episode isn't in the library");
    await this.mark(userId, { episodeId }, watched);
    await this.publish(userId, episode.season.libraryItemId, episodeId);
  }

  async setFavorite(userId: string, libraryItemId: string, favorite: boolean): Promise<void> {
    const { prisma } = this.deps;
    if (!(await prisma.libraryItem.findUnique({ where: { id: libraryItemId }, select: { id: true } }))) {
      throw new HttpError(404, "NOT_FOUND", "That title isn't in the library");
    }
    if (favorite) {
      await prisma.favorite.upsert({
        where: { userId_libraryItemId: { userId, libraryItemId } },
        create: { userId, libraryItemId },
        update: {},
      });
    } else {
      await prisma.favorite.deleteMany({ where: { userId, libraryItemId } });
    }
    await this.publish(userId, libraryItemId, null);
  }

  // ---- reads ----

  private async orderedEpisodes(libraryItemId: string): Promise<OrderedEpisode[]> {
    const seasons = await this.deps.prisma.season.findMany({
      where: { libraryItemId },
      include: { episodes: { include: { file: { select: { id: true } } } } },
    });
    return seasons
      .sort((a, b) => seasonOrder(a.seasonNumber) - seasonOrder(b.seasonNumber))
      .flatMap((s) =>
        s.episodes
          .sort((a, b) => a.episodeNumber - b.episodeNumber)
          .map((e) => ({ id: e.id, seasonNumber: s.seasonNumber, episodeNumber: e.episodeNumber, title: e.title, airDate: e.airDate, fileId: e.file?.id ?? null })),
      );
  }

  /** Episodes it makes sense to mark watched: ones you have, or that have aired. */
  private async watchableEpisodes(libraryItemId: string): Promise<OrderedEpisode[]> {
    const now = Date.now();
    return (await this.orderedEpisodes(libraryItemId)).filter((e) => e.fileId || (e.airDate && e.airDate.getTime() <= now));
  }

  /** Your state for each title, for library cards and filters. */
  async states(userId: string, items: { id: string; type: MediaType }[]): Promise<Map<string, ItemWatchState>> {
    const { prisma } = this.deps;
    const ids = items.map((i) => i.id);
    const [favorites, movieRows, episodeRows, episodeFiles] = await Promise.all([
      prisma.favorite.findMany({ where: { userId, libraryItemId: { in: ids } }, select: { libraryItemId: true } }),
      prisma.watchProgress.findMany({ where: { userId, libraryItemId: { in: ids } } }),
      prisma.watchProgress.findMany({
        where: { userId, episode: { season: { libraryItemId: { in: ids } } } },
        select: { watched: true, positionSecs: true, episodeId: true, episode: { select: { season: { select: { libraryItemId: true } } } } },
      }),
      prisma.mediaFile.findMany({ where: { libraryItemId: { in: ids }, episodeId: { not: null } }, select: { libraryItemId: true, episodeId: true } }),
    ]);
    const favoriteSet = new Set(favorites.map((f) => f.libraryItemId));
    const movieByItem = new Map(movieRows.map((r) => [r.libraryItemId!, r]));
    const availableByItem = new Map<string, Set<string>>();
    for (const f of episodeFiles) {
      const set = availableByItem.get(f.libraryItemId!) ?? new Set<string>();
      set.add(f.episodeId!);
      availableByItem.set(f.libraryItemId!, set);
    }
    const episodesByItem = new Map<string, typeof episodeRows>();
    for (const r of episodeRows) {
      const key = r.episode!.season.libraryItemId;
      episodesByItem.set(key, [...(episodesByItem.get(key) ?? []), r]);
    }

    const out = new Map<string, ItemWatchState>();
    for (const item of items) {
      const favorite = favoriteSet.has(item.id);
      if (item.type === "MOVIE") {
        const row = movieByItem.get(item.id);
        const status = row?.watched ? "watched" : row && row.positionSecs >= RESUME_MIN_SECS ? "in-progress" : "unwatched";
        const progress = row?.watched ? 1 : status === "in-progress" && row?.durationSecs ? row.positionSecs / row.durationSecs : null;
        out.set(item.id, { status, progress, unwatchedEpisodes: 0, favorite });
        continue;
      }
      const available = availableByItem.get(item.id) ?? new Set<string>();
      const rows = episodesByItem.get(item.id) ?? [];
      const watchedAvailable = rows.filter((r) => r.watched && available.has(r.episodeId!)).length;
      const started = rows.some((r) => r.watched || r.positionSecs >= RESUME_MIN_SECS);
      const status = available.size > 0 && watchedAvailable >= available.size ? "watched" : started ? "in-progress" : "unwatched";
      out.set(item.id, {
        status,
        progress: started && available.size ? watchedAvailable / available.size : null,
        unwatchedEpisodes: available.size - watchedAvailable,
        favorite,
      });
    }
    return out;
  }

  async movieProgress(userId: string, libraryItemId: string): Promise<ProgressView | null> {
    return progressView(await this.deps.prisma.watchProgress.findFirst({ where: { userId, libraryItemId } }));
  }

  async episodeProgress(userId: string, episodeIds: string[]): Promise<Map<string, ProgressView>> {
    const rows = await this.deps.prisma.watchProgress.findMany({ where: { userId, episodeId: { in: episodeIds } } });
    return new Map(rows.map((r) => [r.episodeId!, progressView(r)!]));
  }

  /**
   * The episode to play next: the one you're part-way through if that's what you watched last, otherwise
   * the first unwatched episode (that you have) after the last one you touched. null when you're caught up.
   */
  async nextUp(userId: string, libraryItemId: string): Promise<NextUpView | null> {
    const episodes = await this.orderedEpisodes(libraryItemId);
    const rows = await this.deps.prisma.watchProgress.findMany({
      where: { userId, episodeId: { in: episodes.map((e) => e.id) } },
      orderBy: { updatedAt: "desc" },
    });
    const byEpisode = new Map(rows.map((r) => [r.episodeId!, r]));
    const view = (e: OrderedEpisode, positionSecs = 0): NextUpView => ({
      episodeId: e.id,
      fileId: e.fileId!,
      seasonNumber: e.seasonNumber,
      episodeNumber: e.episodeNumber,
      title: e.title,
      positionSecs,
    });

    const latest = rows[0];
    if (!latest) {
      const first = episodes.find((e) => e.fileId);
      return first ? view(first) : null;
    }
    const at = episodes.findIndex((e) => e.id === latest.episodeId);
    if (at >= 0 && episodes[at]!.fileId && isResumable(progressView(latest))) return view(episodes[at]!, latest.positionSecs);
    const after = episodes.slice(at + 1).find((e) => e.fileId && !byEpisode.get(e.id)?.watched);
    if (after) return view(after, isResumable(progressView(byEpisode.get(after.id))) ? byEpisode.get(after.id)!.positionSecs : 0);
    // Nothing after it: an earlier episode you skipped, if any.
    const skipped = episodes.find((e) => e.fileId && !byEpisode.get(e.id)?.watched);
    return skipped ? view(skipped, isResumable(progressView(byEpisode.get(skipped.id))) ? byEpisode.get(skipped.id)!.positionSecs : 0) : null;
  }

  /** The episode after this one (for "Up next" at the end of an episode), if you have it. */
  async episodeAfter(episodeId: string): Promise<OrderedEpisode | null> {
    const episode = await this.deps.prisma.episode.findUnique({ where: { id: episodeId }, include: { season: true } });
    if (!episode) return null;
    const episodes = await this.orderedEpisodes(episode.season.libraryItemId);
    const at = episodes.findIndex((e) => e.id === episodeId);
    return episodes.slice(at + 1).find((e) => e.fileId) ?? null;
  }

  /** Movies part-way through and shows with an episode to watch next, most recent first (blueprint §7). */
  async continueWatching(userId: string): Promise<ContinueWatchingEntry[]> {
    const { prisma } = this.deps;
    const since = new Date(Date.now() - CONTINUE_DAYS * 86_400_000);
    const rows = await prisma.watchProgress.findMany({
      where: { userId, updatedAt: { gte: since } },
      orderBy: { updatedAt: "desc" },
      take: 300,
      include: { libraryItem: true, episode: { select: { season: { select: { libraryItem: true } } } } },
    });

    const seen = new Set<string>();
    const out: ContinueWatchingEntry[] = [];
    for (const row of rows) {
      const item = row.libraryItem ?? row.episode?.season.libraryItem;
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      const itemView = {
        id: item.id,
        type: item.type,
        title: item.title,
        year: item.year,
        posterUrl: cachedImageUrl(item.posterUrl),
        backdropUrl: cachedImageUrl(item.backdropUrl),
      };

      if (row.libraryItemId) {
        if (!isResumable(progressView(row))) continue;
        const file = await prisma.mediaFile.findFirst({ where: { libraryItemId: item.id, episodeId: null }, orderBy: { sizeBytes: "desc" } });
        if (!file) continue;
        out.push({ item: itemView, episode: null, fileId: file.id, kind: "resume", positionSecs: row.positionSecs, durationSecs: row.durationSecs, updatedAt: row.updatedAt.toISOString() });
      } else {
        const next = await this.nextUp(userId, item.id);
        if (!next) continue;
        const [episode, progress] = await Promise.all([
          prisma.episode.findUniqueOrThrow({ where: { id: next.episodeId }, select: { stillUrl: true } }),
          prisma.watchProgress.findFirst({ where: { userId, episodeId: next.episodeId } }),
        ]);
        out.push({
          item: itemView,
          episode: { id: next.episodeId, seasonNumber: next.seasonNumber, episodeNumber: next.episodeNumber, title: next.title, stillUrl: cachedImageUrl(episode.stillUrl) },
          fileId: next.fileId,
          kind: next.positionSecs > 0 ? "resume" : "next",
          positionSecs: next.positionSecs,
          durationSecs: progress?.durationSecs ?? null,
          updatedAt: row.updatedAt.toISOString(),
        });
      }
      if (out.length >= CONTINUE_LIMIT) break;
    }
    return out;
  }
}
