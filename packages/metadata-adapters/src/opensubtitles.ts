import type { SubtitleSearchResult } from "@hivelive/shared";
import { RateLimiter } from "./http.js";
import { MetadataError } from "./types.js";

export const OPENSUBTITLES_API_URL = "https://api.opensubtitles.com/api/v1";
/** OpenSubtitles asks every app to identify itself in the User-Agent. */
const USER_AGENT = "HiveLive v0.2.3";

export interface OpenSubtitlesOptions {
  apiKey: string;
  username?: string | null;
  password?: string | null;
  apiUrl?: string;
  minIntervalMs?: number;
}

export interface SubtitleQuery {
  languages: string[];
  moviehash?: string | null;
  /** TMDB id of a movie. */
  tmdbId?: number | null;
  /** TMDB id of the show, for episodes. */
  parentTmdbId?: number | null;
  season?: number | null;
  episode?: number | null;
  /** Free-text fallback when there's no TMDB id. */
  query?: string | null;
}

interface OsSubtitle {
  id: string;
  attributes: {
    language?: string;
    release?: string;
    download_count?: number;
    hearing_impaired?: boolean;
    moviehash_match?: boolean;
    ai_translated?: boolean;
    machine_translated?: boolean;
    files?: Array<{ file_id: number; file_name?: string }>;
  };
}

/**
 * OpenSubtitles REST API. Quirk: it redirects unless query parameters are sorted alphabetically
 * and lowercase, so we always build them that way.
 */
export class OpenSubtitlesClient {
  private token: string | null = null;
  private readonly apiUrl: string;
  private readonly limiter: RateLimiter;

  constructor(private readonly options: OpenSubtitlesOptions) {
    this.apiUrl = options.apiUrl ?? OPENSUBTITLES_API_URL;
    this.limiter = new RateLimiter(options.minIntervalMs ?? 250);
  }

  private headers(): Record<string, string> {
    return {
      "Api-Key": this.options.apiKey,
      "User-Agent": USER_AGENT,
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private async call<T>(method: "GET" | "POST", path: string, body?: object): Promise<T> {
    return this.limiter.run(async () => {
      let res: Response;
      try {
        res = await fetch(`${this.apiUrl}${path}`, {
          method,
          headers: this.headers(),
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(15_000),
          redirect: "error",
        });
      } catch (err) {
        const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err);
        throw new MetadataError(`Couldn't reach OpenSubtitles (${cause})`);
      }
      const data = (await res.json().catch(() => ({}))) as T & { message?: string; reset_time?: string };
      if (res.status === 401 || res.status === 403) {
        throw new MetadataError(path === "/login" ? "OpenSubtitles rejected the username or password" : "OpenSubtitles rejected the API key");
      }
      if (res.status === 406) {
        const reset = data.reset_time ? ` (resets in ${data.reset_time})` : "";
        throw new MetadataError(`Today's OpenSubtitles download limit is used up${reset}. Logging in raises it.`);
      }
      if (res.status === 429) throw new MetadataError("OpenSubtitles is rate-limiting requests; try again shortly");
      if (!res.ok) throw new MetadataError(`OpenSubtitles responded with HTTP ${res.status}${data.message ? `: ${data.message}` : ""}`);
      return data;
    });
  }

  private async ensureLogin(): Promise<void> {
    if (this.token || !this.options.username) return;
    const res = await this.call<{ token?: string }>("POST", "/login", {
      username: this.options.username,
      password: this.options.password ?? "",
    });
    if (!res.token) throw new MetadataError("OpenSubtitles accepted the login but sent no token");
    this.token = res.token;
  }

  /** Validates the key (and login, if set). */
  async test(): Promise<void> {
    if (this.options.username) return this.ensureLogin();
    await this.call("GET", "/infos/formats");
  }

  async search(q: SubtitleQuery): Promise<SubtitleSearchResult[]> {
    const params: Record<string, string> = { languages: [...q.languages].sort().join(",") };
    if (q.moviehash) params.moviehash = q.moviehash;
    if (q.parentTmdbId) {
      params.parent_tmdb_id = String(q.parentTmdbId);
      if (q.season != null) params.season_number = String(q.season);
      if (q.episode != null) params.episode_number = String(q.episode);
    } else if (q.tmdbId) {
      params.tmdb_id = String(q.tmdbId);
    } else if (q.query) {
      params.query = q.query.toLowerCase();
      if (q.season != null) params.season_number = String(q.season);
      if (q.episode != null) params.episode_number = String(q.episode);
    }
    const qs = Object.keys(params)
      .sort()
      .map((k) => `${k}=${encodeURIComponent(params[k]!)}`)
      .join("&");

    const res = await this.call<{ data?: OsSubtitle[] }>("GET", `/subtitles?${qs}`);
    return (res.data ?? []).flatMap((s): SubtitleSearchResult[] => {
      const file = s.attributes.files?.[0];
      if (!file) return [];
      return [
        {
          fileId: String(file.file_id),
          language: (s.attributes.language ?? "und").slice(0, 2).toLowerCase(),
          release: s.attributes.release || file.file_name || "Unknown release",
          downloadCount: s.attributes.download_count ?? 0,
          hearingImpaired: Boolean(s.attributes.hearing_impaired),
          hashMatch: Boolean(s.attributes.moviehash_match),
          machineTranslated: Boolean(s.attributes.ai_translated || s.attributes.machine_translated),
        },
      ];
    });
  }

  /** Downloads a subtitle file (SRT). Counts against the daily quota. */
  async download(fileId: string): Promise<Uint8Array> {
    await this.ensureLogin();
    const { link } = await this.call<{ link?: string }>("POST", "/download", { file_id: Number(fileId) });
    if (!link) throw new MetadataError("OpenSubtitles didn't return a download link");
    let res: Response;
    try {
      res = await fetch(link, { signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new MetadataError("Couldn't download the subtitle file");
    }
    if (!res.ok) throw new MetadataError(`Subtitle download failed (HTTP ${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 5 * 1024 ** 2) throw new MetadataError("That subtitle file is suspiciously large");
    return bytes;
  }
}

/** Best first: exact file (hash) matches, human translations, then popularity. */
export function rankSubtitles(results: SubtitleSearchResult[]): SubtitleSearchResult[] {
  return [...results].sort(
    (a, b) =>
      Number(b.hashMatch) - Number(a.hashMatch) ||
      Number(a.machineTranslated) - Number(b.machineTranslated) ||
      b.downloadCount - a.downloadCount,
  );
}
