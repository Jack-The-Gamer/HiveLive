import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import type { PrismaClient, SubtitleTrack } from "@hivelive/db";
import {
  decodeSubtitle,
  languageName,
  type SubtitleSearchResult,
  type SubtitleSettingsView,
  type SubtitleSource,
  type SubtitleTrackView,
} from "@hivelive/shared";
import { movieHash, type LibraryRoots, type SecretBox } from "@hivelive/shared/node";
import { OpenSubtitlesClient, rankSubtitles } from "./opensubtitles.js";
import { MetadataError } from "./types.js";

export const SUBTITLE_SETTING = "subtitles.opensubtitles";
export const NO_OPENSUBTITLES_KEY = "Add an OpenSubtitles API key in Settings → Subtitles to search for subtitles.";

interface StoredSecrets {
  apiKey: string;
  username: string | null;
  password: string | null;
}
interface StoredPrefs {
  languages: string[];
  autoDownload: boolean;
}
const DEFAULT_PREFS: StoredPrefs = { languages: ["en"], autoDownload: false };

export function trackView(t: SubtitleTrack): SubtitleTrackView {
  const flags = [t.hearingImpaired && "SDH", t.forced && "Forced"].filter(Boolean).join(", ");
  return {
    id: t.id,
    language: t.language,
    label: `${languageName(t.language)}${flags ? ` (${flags})` : ""}`,
    source: t.source as SubtitleSource,
    hearingImpaired: t.hearingImpaired,
    forced: t.forced,
  };
}

/** Subtitle tracks for library files: listing, OpenSubtitles search/download, and settings. */
export function createSubtitleService(deps: {
  prisma: PrismaClient;
  secrets: SecretBox;
  /** The library folders: subtitles are only written inside them. */
  library: LibraryRoots;
  apiUrl?: string;
  minIntervalMs?: number;
}) {
  const { prisma, secrets, library } = deps;
  let cached: { key: string; client: OpenSubtitlesClient } | null = null;

  async function settingsRow() {
    const row = await prisma.appSetting.findUnique({ where: { key: SUBTITLE_SETTING } });
    const stored = row?.valueEnc ? (JSON.parse(secrets.decrypt(row.valueEnc)) as StoredSecrets) : null;
    const prefs = { ...DEFAULT_PREFS, ...((row?.value as Partial<StoredPrefs> | null) ?? {}) };
    return { row, stored, prefs };
  }

  async function client(): Promise<OpenSubtitlesClient> {
    const { row, stored } = await settingsRow();
    if (!stored) throw new MetadataError(NO_OPENSUBTITLES_KEY);
    const key = String(row!.updatedAt.getTime());
    if (cached?.key !== key) {
      cached = { key, client: new OpenSubtitlesClient({ ...stored, apiUrl: deps.apiUrl, minIntervalMs: deps.minIntervalMs }) };
    }
    return cached.client;
  }

  async function settings(): Promise<SubtitleSettingsView> {
    const { stored, prefs } = await settingsRow();
    return { configured: Boolean(stored), username: stored?.username ?? null, ...prefs };
  }

  /** Saves settings. A new key or login is tested first; omitted secrets keep the saved ones. */
  async function saveSettings(input: {
    apiKey?: string;
    username?: string;
    password?: string;
    languages: string[];
    autoDownload: boolean;
  }): Promise<SubtitleSettingsView> {
    const { stored } = await settingsRow();
    const apiKey = input.apiKey ?? stored?.apiKey;
    if (!apiKey) throw new MetadataError("Enter your OpenSubtitles API key");
    const username = input.username === undefined ? (stored?.username ?? null) : input.username || null;
    const password = username ? (input.password || stored?.password || null) : null;
    const next: StoredSecrets = { apiKey, username, password };

    const changed = !stored || stored.apiKey !== apiKey || stored.username !== username || stored.password !== password;
    if (changed) await new OpenSubtitlesClient({ ...next, apiUrl: deps.apiUrl, minIntervalMs: 0 }).test();

    const prefs: StoredPrefs = { languages: input.languages, autoDownload: input.autoDownload };
    await prisma.appSetting.upsert({
      where: { key: SUBTITLE_SETTING },
      create: { key: SUBTITLE_SETTING, valueEnc: secrets.encrypt(JSON.stringify(next)), value: { ...prefs } },
      update: { valueEnc: secrets.encrypt(JSON.stringify(next)), value: { ...prefs } },
    });
    return settings();
  }

  async function removeSettings(): Promise<void> {
    await prisma.appSetting.deleteMany({ where: { key: SUBTITLE_SETTING } });
    cached = null;
  }

  async function fileOr404(mediaFileId: string) {
    const file = await prisma.mediaFile.findUnique({
      where: { id: mediaFileId },
      include: { libraryItem: true, episode: { include: { season: true } } },
    });
    if (!file?.libraryItem) throw new MetadataError("That file isn't in the library");
    return file;
  }

  async function tracks(mediaFileId: string): Promise<SubtitleTrackView[]> {
    const rows = await prisma.subtitleTrack.findMany({ where: { mediaFileId }, orderBy: [{ language: "asc" }, { createdAt: "asc" }] });
    return rows.map(trackView);
  }

  /** OpenSubtitles results for one library file, best first (exact-file hash matches lead). */
  async function search(mediaFileId: string, languages?: string[]): Promise<SubtitleSearchResult[]> {
    const file = await fileOr404(mediaFileId);
    const os = await client();
    const langs = languages?.length ? languages : (await settingsRow()).prefs.languages;
    const item = file.libraryItem!;
    const hash = existsSync(file.path) ? await movieHash(file.path).catch(() => null) : null;
    const results = await os.search({
      languages: langs,
      moviehash: hash,
      tmdbId: item.type === "MOVIE" ? item.tmdbId : null,
      parentTmdbId: item.type !== "MOVIE" ? item.tmdbId : null,
      season: file.episode?.season.seasonNumber ?? null,
      episode: file.episode?.episodeNumber ?? null,
      query: item.tmdbId ? null : item.title,
    });
    return rankSubtitles(results);
  }

  /** Downloads a subtitle from OpenSubtitles and stores it next to the video. */
  async function download(mediaFileId: string, osFileId: string, hint?: Partial<SubtitleSearchResult>): Promise<SubtitleTrackView> {
    const file = await fileOr404(mediaFileId);
    const existing = await prisma.subtitleTrack.findFirst({ where: { mediaFileId, source: "opensubtitles", externalId: osFileId } });
    if (existing) return trackView(existing);

    const bytes = await (await client()).download(osFileId);
    const text = decodeSubtitle(bytes);
    if (!/-->/.test(text)) throw new MetadataError("OpenSubtitles sent a file that isn't SRT");

    const language = hint?.language ?? "und";
    const base = file.path.slice(0, -extname(file.path).length);
    const dest = `${base}.${language}.os${osFileId}.srt`;
    if (!library.rootOf(dest)) throw new MetadataError("Refusing to write outside the library folder");
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, text, "utf8");

    const track = await prisma.subtitleTrack.create({
      data: {
        mediaFileId,
        path: dest,
        language,
        source: "opensubtitles",
        format: "srt",
        hearingImpaired: Boolean(hint?.hearingImpaired),
        externalId: osFileId,
      },
    });
    return trackView(track);
  }

  /**
   * Fetches the best subtitle in the first preferred language for each file of an item that lacks one.
   * Used after organizing when auto-download is on. Returns how many were downloaded.
   */
  async function autoFetch(libraryItemId: string): Promise<number> {
    const { stored, prefs } = await settingsRow();
    if (!stored || !prefs.autoDownload) return 0;
    const lang = prefs.languages[0]!;
    const files = await prisma.mediaFile.findMany({
      where: { libraryItemId, subtitles: { none: { language: lang } } },
      select: { id: true },
    });
    let fetched = 0;
    for (const f of files) {
      const [best] = await search(f.id, [lang]);
      if (!best) continue;
      await download(f.id, best.fileId, best);
      fetched++;
    }
    return fetched;
  }

  return { settings, saveSettings, removeSettings, tracks, search, download, autoFetch };
}

export type SubtitleService = ReturnType<typeof createSubtitleService>;
