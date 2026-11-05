import { fetchJson, RateLimiter, stripHtml } from "./http.js";
import { MetadataError, type ProviderCandidate, type ProviderDetails } from "./types.js";

export const ANILIST_API_URL = "https://graphql.anilist.co";

interface AniListMedia {
  id: number;
  title: { romaji?: string | null; english?: string | null; native?: string | null };
  startDate?: { year?: number | null } | null;
  description?: string | null;
  coverImage?: { extraLarge?: string | null; large?: string | null } | null;
  bannerImage?: string | null;
  averageScore?: number | null;
  popularity?: number | null;
  genres?: string[] | null;
  duration?: number | null;
  characters?: {
    edges?: Array<{
      node?: { name?: { full?: string | null } | null } | null;
      voiceActors?: Array<{ name?: { full?: string | null } | null; image?: { large?: string | null } | null }> | null;
    }> | null;
  } | null;
}

const FIELDS = `id title { romaji english native } startDate { year } description(asHtml: false)
  coverImage { extraLarge large } bannerImage averageScore popularity genres duration`;

const SEARCH = `query ($search: String) { Page(perPage: 8) { media(search: $search, type: ANIME, sort: SEARCH_MATCH) { ${FIELDS} } } }`;
const TRENDING = `query { Page(perPage: 20) { media(type: ANIME, sort: TRENDING_DESC, isAdult: false) { ${FIELDS} } } }`;
const DETAILS = `query ($id: Int) { Media(id: $id, type: ANIME) { ${FIELDS}
  characters(sort: ROLE, perPage: 12) { edges { node { name { full } } voiceActors(language: JAPANESE) { name { full } image { large } } } } } }`;

const RECOMMENDATIONS = `query ($id: Int) { Media(id: $id, type: ANIME) {
  recommendations(sort: RATING_DESC, perPage: 20) { nodes { mediaRecommendation { ${FIELDS} } } } } }`;
const BY_GENRE = `query ($genre: String) { Page(perPage: 20) {
  media(type: ANIME, genre: $genre, sort: POPULARITY_DESC, isAdult: false) { ${FIELDS} } } }`;

const AIRING = `query ($id: Int, $page: Int) { Media(id: $id, type: ANIME) { status episodes
  airingSchedule(page: $page, perPage: 50) { pageInfo { hasNextPage } nodes { episode airingAt } } } }`;

interface AniListAiring {
  status?: string | null;
  episodes?: number | null;
  airingSchedule?: { pageInfo?: { hasNextPage?: boolean | null } | null; nodes?: Array<{ episode: number; airingAt: number }> | null } | null;
}

/**
 * AniList's public GraphQL API: anime metadata, no key needed. Create one per process: it spaces
 * requests (AniList allows 90/minute, sometimes lowered to 30, so the default is one every 2s).
 */
export class AniListClient {
  private readonly limiter: RateLimiter;

  constructor(
    private readonly apiUrl: string = ANILIST_API_URL,
    minIntervalMs = 2_000,
  ) {
    this.limiter = new RateLimiter(minIntervalMs);
  }

  private async query<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await this.limiter.run(() =>
      fetchJson<{ data?: T; errors?: Array<{ message: string; status?: number }> }>("AniList", this.apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query, variables }),
      }),
    );
    if (res.errors?.length) {
      if (res.errors.some((e) => e.status === 404)) throw new MetadataError("AniList doesn't know that title");
      throw new MetadataError(`AniList error: ${res.errors[0]!.message}`);
    }
    if (!res.data) throw new MetadataError("AniList sent an empty response");
    return res.data;
  }

  private titleOf(m: AniListMedia): string {
    return m.title.english ?? m.title.romaji ?? m.title.native ?? "Untitled";
  }

  private candidate(m: AniListMedia): ProviderCandidate {
    return {
      provider: "anilist",
      externalId: String(m.id),
      type: "ANIME",
      title: this.titleOf(m),
      originalTitle: m.title.native ?? null,
      // Release groups usually use the romaji title ("Sousou no Frieren"), so match against all of them.
      altTitles: [m.title.romaji, m.title.english, m.title.native].filter((t): t is string => Boolean(t)),
      year: m.startDate?.year ?? null,
      overview: stripHtml(m.description),
      posterUrl: m.coverImage?.large ?? m.coverImage?.extraLarge ?? null,
      backdropUrl: m.bannerImage ?? null,
      rating: m.averageScore ? m.averageScore / 10 : null,
      popularity: m.popularity ?? 0,
      genres: m.genres ?? [],
    };
  }

  async search(query: string): Promise<ProviderCandidate[]> {
    const data = await this.query<{ Page: { media: AniListMedia[] } }>(SEARCH, { search: query });
    return data.Page.media.map((m) => this.candidate(m));
  }

  /** Currently trending anime (Discover). */
  async trending(): Promise<ProviderCandidate[]> {
    const data = await this.query<{ Page: { media: AniListMedia[] } }>(TRENDING, {});
    return data.Page.media.map((m) => this.candidate(m));
  }

  /** "Because you watched X" (blueprint §10): AniList users' recommendations for an anime. */
  async recommendations(id: string): Promise<ProviderCandidate[]> {
    const data = await this.query<{ Media: { recommendations?: { nodes?: Array<{ mediaRecommendation?: AniListMedia | null }> } } }>(
      RECOMMENDATIONS,
      { id: Number(id) },
    );
    return (data.Media.recommendations?.nodes ?? []).flatMap((n) => (n.mediaRecommendation ? [this.candidate(n.mediaRecommendation)] : []));
  }

  /** Popular anime in a genre, for genre rows. */
  async byGenre(genre: string): Promise<ProviderCandidate[]> {
    const data = await this.query<{ Page: { media: AniListMedia[] } }>(BY_GENRE, { genre });
    return data.Page.media.map((m) => this.candidate(m));
  }

  /**
   * Airing status ("RELEASING", "FINISHED", "NOT_YET_RELEASED", ...) and when each episode airs. AniList numbers
   * episodes per series, which matches how anime is organized (one season, absolute numbers).
   */
  async airing(id: string): Promise<{ status: string | null; totalEpisodes: number | null; schedule: Array<{ episodeNumber: number; airDate: Date }> }> {
    const schedule: Array<{ episodeNumber: number; airDate: Date }> = [];
    let media: AniListAiring | null = null;
    for (let page = 1; page <= 10; page++) {
      const data = await this.query<{ Media: AniListAiring }>(AIRING, { id: Number(id), page });
      media = data.Media;
      for (const n of media.airingSchedule?.nodes ?? []) schedule.push({ episodeNumber: n.episode, airDate: new Date(n.airingAt * 1000) });
      if (!media.airingSchedule?.pageInfo?.hasNextPage) break;
    }
    return { status: media?.status ?? null, totalEpisodes: media?.episodes ?? null, schedule };
  }

  async details(id: string): Promise<ProviderDetails> {
    const data = await this.query<{ Media: AniListMedia }>(DETAILS, { id: Number(id) });
    const m = data.Media;
    return {
      provider: "anilist",
      externalId: String(m.id),
      title: this.titleOf(m),
      originalTitle: m.title.native ?? null,
      year: m.startDate?.year ?? null,
      overview: stripHtml(m.description),
      tagline: null,
      posterUrl: m.coverImage?.extraLarge ?? m.coverImage?.large ?? null,
      backdropUrl: m.bannerImage ?? null,
      genres: m.genres ?? [],
      rating: m.averageScore ? m.averageScore / 10 : null,
      runtimeMins: m.duration ?? null,
      cast: (m.characters?.edges ?? []).flatMap((e) => {
        const actor = e.voiceActors?.[0];
        const name = actor?.name?.full ?? e.node?.name?.full;
        return name
          ? [{ name, character: actor ? (e.node?.name?.full ?? null) : null, photoUrl: actor?.image?.large ?? null }]
          : [];
      }),
    };
  }
}
