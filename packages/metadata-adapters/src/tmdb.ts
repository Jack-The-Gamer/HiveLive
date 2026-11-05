import { fetchJson, RateLimiter, yearOf } from "./http.js";
import { MetadataError, type EpisodeDetails, type ProviderCandidate, type ProviderDetails } from "./types.js";

export interface TmdbOptions {
  /** v3 API key, or v4 "API Read Access Token" (a long JWT). Both work. */
  apiKey: string;
  apiUrl?: string;
  imageUrl?: string;
}

export const TMDB_API_URL = "https://api.themoviedb.org/3";
export const TMDB_IMAGE_URL = "https://image.tmdb.org/t/p";

interface TmdbSearchResult {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  genre_ids?: number[];
}

interface TmdbCredits {
  cast?: Array<{ name: string; character?: string; profile_path?: string | null; order?: number }>;
}

interface TmdbDetails extends TmdbSearchResult {
  /** TV: "Returning Series", "Ended", "Canceled", "In Production", "Planned", "Pilot". */
  status?: string;
  seasons?: Array<{ season_number: number; episode_count?: number }>;
  tagline?: string;
  genres?: Array<{ name: string }>;
  runtime?: number;
  episode_run_time?: number[];
  credits?: TmdbCredits;
}

interface TmdbSeason {
  episodes?: Array<{ episode_number: number; name?: string; overview?: string; air_date?: string; still_path?: string | null }>;
}

// TMDB allows ~50 requests/second; stay well under it.
const limiter = new RateLimiter(40);

export class TmdbClient {
  private readonly apiUrl: string;
  private readonly imageUrl: string;
  /** Genre id → name, per type (movie and TV genres differ, e.g. "Science Fiction" vs "Sci-Fi & Fantasy"). */
  private genreLists: Promise<Record<"MOVIE" | "TV", Map<number, string>>> | null = null;

  constructor(private readonly options: TmdbOptions) {
    this.apiUrl = options.apiUrl ?? TMDB_API_URL;
    this.imageUrl = options.imageUrl ?? TMDB_IMAGE_URL;
  }

  private image(path: string | null | undefined, size: string): string | null {
    return path ? `${this.imageUrl}/${size}${path}` : null;
  }

  private get<T>(path: string, params: Record<string, string | number | undefined> = {}): Promise<T> {
    const url = new URL(`${this.apiUrl}${path}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Accept: "application/json" };
    // v4 read-access tokens are JWTs and go in a header; v3 keys go in the query string.
    if (this.options.apiKey.startsWith("eyJ")) headers.Authorization = `Bearer ${this.options.apiKey}`;
    else url.searchParams.set("api_key", this.options.apiKey);
    return limiter.run(() => fetchJson<T>("TMDB", url, { headers }));
  }

  private genres(): Promise<Record<"MOVIE" | "TV", Map<number, string>>> {
    if (!this.genreLists) {
      const list = (p: string) =>
        this.get<{ genres?: Array<{ id: number; name: string }> }>(p).then((r) => new Map((r.genres ?? []).map((g) => [g.id, g.name])));
      this.genreLists = Promise.all([list("/genre/movie/list"), list("/genre/tv/list")]).then(([MOVIE, TV]) => ({ MOVIE, TV }));
      this.genreLists.catch(() => (this.genreLists = null));
    }
    return this.genreLists;
  }

  /** Candidates with genre names filled in (missing genres never fail the list). */
  private async withGenres(type: "MOVIE" | "TV", results: TmdbSearchResult[]): Promise<ProviderCandidate[]> {
    const names = await this.genres().then((g) => g[type]).catch(() => new Map<number, string>());
    return results.map((r) => ({
      ...this.candidate(type, r),
      genres: (r.genre_ids ?? []).map((id) => names.get(id)).filter((g): g is string => Boolean(g)),
    }));
  }

  async test(): Promise<void> {
    const res = await this.get<{ success?: boolean }>("/authentication");
    if (!res.success) throw new MetadataError("TMDB didn't accept the key");
  }

  async search(type: "MOVIE" | "TV", query: string, year?: number | null): Promise<ProviderCandidate[]> {
    const path = type === "MOVIE" ? "/search/movie" : "/search/tv";
    const yearParam = type === "MOVIE" ? "primary_release_year" : "first_air_date_year";
    const run = (withYear: boolean) =>
      this.get<{ results?: TmdbSearchResult[] }>(path, {
        query,
        include_adult: "false",
        ...(withYear && year ? { [yearParam]: year } : {}),
      });
    let { results = [] } = await run(true);
    // Release years in torrent names are sometimes off by one; retry without the year.
    if (results.length === 0 && year) ({ results = [] } = await run(false));

    return results.slice(0, 10).map((r) => this.candidate(type, r));
  }

  /** This week's trending titles (Discover). */
  async trending(type: "MOVIE" | "TV"): Promise<ProviderCandidate[]> {
    const { results = [] } = await this.get<{ results?: TmdbSearchResult[] }>(
      `/trending/${type === "MOVIE" ? "movie" : "tv"}/week`,
    );
    return this.withGenres(type, results.slice(0, 20));
  }

  /** "Because you watched X" (blueprint §10): TMDB's recommendations for a title. */
  async recommendations(type: "MOVIE" | "TV", id: string): Promise<ProviderCandidate[]> {
    const { results = [] } = await this.get<{ results?: TmdbSearchResult[] }>(
      `/${type === "MOVIE" ? "movie" : "tv"}/${encodeURIComponent(id)}/recommendations`,
    );
    return this.withGenres(type, results.slice(0, 20));
  }

  /** Popular titles in a genre (by name), for genre rows. Unknown genres give an empty list. */
  async byGenre(type: "MOVIE" | "TV", genre: string): Promise<ProviderCandidate[]> {
    const lists = await this.genres();
    const id = [...lists[type]].find(([, name]) => name.toLowerCase() === genre.toLowerCase())?.[0];
    if (id === undefined) return [];
    const { results = [] } = await this.get<{ results?: TmdbSearchResult[] }>(`/discover/${type === "MOVIE" ? "movie" : "tv"}`, {
      with_genres: id,
      sort_by: "popularity.desc",
      "vote_count.gte": 50,
      include_adult: "false",
    });
    return this.withGenres(type, results.slice(0, 20));
  }

  private candidate(type: "MOVIE" | "TV", r: TmdbSearchResult): ProviderCandidate {
    return {
      provider: "tmdb",
      externalId: String(r.id),
      type,
      title: r.title ?? r.name ?? "Untitled",
      originalTitle: r.original_title ?? r.original_name ?? null,
      altTitles: [r.original_title ?? r.original_name ?? ""].filter(Boolean),
      year: yearOf(r.release_date ?? r.first_air_date),
      overview: r.overview || null,
      posterUrl: this.image(r.poster_path, "w342"),
      backdropUrl: this.image(r.backdrop_path, "w1280"),
      rating: r.vote_count ? Math.round((r.vote_average ?? 0) * 10) / 10 : null,
      popularity: r.popularity ?? 0,
    };
  }

  async details(type: "MOVIE" | "TV", id: string): Promise<ProviderDetails> {
    const d = await this.get<TmdbDetails>(`/${type === "MOVIE" ? "movie" : "tv"}/${encodeURIComponent(id)}`, {
      append_to_response: "credits",
    });
    const cast = [...(d.credits?.cast ?? [])]
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
      .slice(0, 12)
      .map((c) => ({ name: c.name, character: c.character || null, photoUrl: this.image(c.profile_path, "w185") }));
    return {
      provider: "tmdb",
      externalId: String(d.id),
      title: d.title ?? d.name ?? "Untitled",
      originalTitle: d.original_title ?? d.original_name ?? null,
      year: yearOf(d.release_date ?? d.first_air_date),
      overview: d.overview || null,
      tagline: d.tagline || null,
      posterUrl: this.image(d.poster_path, "w500"),
      backdropUrl: this.image(d.backdrop_path, "w1280"),
      genres: (d.genres ?? []).map((g) => g.name),
      rating: d.vote_count ? Math.round((d.vote_average ?? 0) * 10) / 10 : null,
      runtimeMins: d.runtime ?? d.episode_run_time?.[0] ?? null,
      cast,
    };
  }

  /** A show's status and its seasons, to find episodes we don't have yet. */
  async tvStatus(tvId: string): Promise<{ status: string | null; seasons: number[] }> {
    const d = await this.get<TmdbDetails>(`/tv/${encodeURIComponent(tvId)}`);
    return { status: d.status ?? null, seasons: (d.seasons ?? []).map((s) => s.season_number) };
  }

  async season(tvId: string, seasonNumber: number): Promise<EpisodeDetails[]> {
    const s = await this.get<TmdbSeason>(`/tv/${encodeURIComponent(tvId)}/season/${seasonNumber}`);
    return (s.episodes ?? []).map((e) => ({
      episodeNumber: e.episode_number,
      title: e.name || null,
      overview: e.overview || null,
      airDate: e.air_date ? new Date(e.air_date) : null,
      stillUrl: this.image(e.still_path, "w300"),
    }));
  }
}
