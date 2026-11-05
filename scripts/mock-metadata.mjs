// A fake TMDB + AniList for tests and local development (no API key or internet needed).
// Data is a small, clearly-labelled mock set; posters are generated solid-colour PNGs.
//
//   pnpm mock:metadata
//   then start the app with TMDB_API_URL, TMDB_IMAGE_URL, ANILIST_API_URL pointing here (see README)
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

export const MOCK_TMDB_KEY = "mock-tmdb-key-0123456789";
export const MOCK_OPENSUBTITLES_KEY = "mock-os-key-1234567890";
export const MOCK_OPENSUBTITLES_LOGIN = { username: "mockuser", password: "mockpass" };

const MOCK_SUBTITLES = [
  { id: "1", fileId: 1001, language: "en", release: "Mock.Release.Exact.File", downloads: 50, hashOnly: true },
  { id: "2", fileId: 1002, language: "en", release: "Mock.Release.Popular", downloads: 5000 },
  { id: "3", fileId: 1003, language: "fr", release: "Mock.Release.French", downloads: 300, machine: true },
];
const mockSrt = (fileId) =>
  `1\r\n00:00:01,000 --> 00:00:04,000\r\n(Mock subtitle ${fileId}) Hello there.\r\n\r\n2\r\n00:00:05,000 --> 00:00:09,500\r\n(Mock) Second line.\r\n`;

const MOVIES = [
  { id: 10331, title: "Night of the Living Dead", date: "1968-10-04", popularity: 30, genres: ["Horror"], runtime: 96 },
  { id: 2383, title: "Night of the Living Dead", date: "1990-10-19", popularity: 12, genres: ["Horror"], runtime: 92 },
  { id: 45745, title: "Sintel", date: "2010-09-27", popularity: 20, genres: ["Animation", "Fantasy"], runtime: 15 },
  { id: 10378, title: "Big Buck Bunny", date: "2008-05-30", popularity: 25, genres: ["Animation", "Comedy"], runtime: 10 },
  { id: 653, title: "Nosferatu", original: "Nosferatu, eine Symphonie des Grauens", date: "1922-02-16", popularity: 18, genres: ["Horror"], runtime: 94 },
  // Public-domain horror, so genre rows and recommendations have enough to show.
  { id: 28501, title: "Carnival of Souls", date: "1962-09-26", popularity: 10, genres: ["Horror"], runtime: 78 },
  { id: 28503, title: "Dementia 13", date: "1963-09-25", popularity: 9, genres: ["Horror"], runtime: 75 },
  { id: 21876, title: "The Last Man on Earth", date: "1964-03-08", popularity: 8, genres: ["Horror"], runtime: 86 },
];
const SHOWS = [
  // Season 2 is "airing": episode 1 aired a week ago, episode 2 today, episode 3 airs next week (relative to now).
  { id: 31911, name: "Pioneer One", date: "2010-06-16", popularity: 5, genres: ["Drama", "Sci-Fi & Fantasy"], seasons: { 1: 6, 2: "airing" }, status: "Returning Series" },
  { id: 2316, name: "The Office", date: "2005-03-24", popularity: 200, genres: ["Comedy"], seasons: { 1: 6 }, status: "Ended" },
  { id: 2996, name: "The Office", date: "2001-07-09", popularity: 60, genres: ["Comedy"], seasons: { 1: 6 }, status: "Ended" },
];
const ANIME = [
  { id: 154587, english: "Frieren: Beyond Journey's End", romaji: "Sousou no Frieren", native: "葬送のフリーレン", year: 2023, score: 91, genres: ["Adventure", "Drama", "Fantasy"] },
  { id: 900001, english: "Mock Anime Two", romaji: "Mokku Anime Tsuu", native: null, year: 2025, score: 78, genres: ["Comedy"] },
  // Releasing: episodes 1–3 have aired (the last an hour ago), episode 4 airs next week.
  { id: 900002, english: "Mock Anime Three", romaji: "Mokku Anime Surii", native: null, year: 2026, score: null, genres: ["Action"], airing: true },
];

// ---- tiny PNG encoder (solid colour) ----
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function solidPng(width, height, [r, g, b]) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const colourFor = (s) => {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return [60 + (h % 150), 60 + ((h >> 8) % 150), 60 + ((h >> 16) % 150)];
};

// ---- TMDB-shaped responses ----
const movieResult = (m) => ({
  genre_ids: genreIds(m.genres, MOVIE_GENRES),
  id: m.id,
  title: m.title,
  original_title: m.original ?? m.title,
  release_date: m.date,
  overview: `(Mock data) ${m.title} is a placeholder overview from HiveLive's mock TMDB.`,
  poster_path: `/poster-${m.id}.png`,
  backdrop_path: `/backdrop-${m.id}.png`,
  popularity: m.popularity,
});
const showResult = (s) => ({
  genre_ids: genreIds(s.genres, TV_GENRES),
  id: s.id,
  name: s.name,
  original_name: s.name,
  first_air_date: s.date,
  overview: `(Mock data) ${s.name} is a placeholder overview from HiveLive's mock TMDB.`,
  poster_path: `/poster-${s.id}.png`,
  backdrop_path: `/backdrop-${s.id}.png`,
  popularity: s.popularity,
});
const credits = (id) => ({
  cast: [0, 1, 2].map((i) => ({ name: `Mock Actor ${i + 1}`, character: `Character ${i + 1}`, profile_path: `/profile-${id}-${i}.png`, order: i })),
});
const words = (q) => (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
const matches = (title, q) => words(q).every((w) => title.toLowerCase().includes(w));

function aniMedia(a) {
  return {
    id: a.id,
    title: { english: a.english, romaji: a.romaji, native: a.native },
    startDate: { year: a.year },
    description: `(Mock data) Placeholder description from HiveLive's mock AniList.<br><br>`,
    coverImage: { extraLarge: null, large: null },
    bannerImage: null,
    averageScore: a.score,
    popularity: 1000,
    genres: a.genres,
    duration: 24,
    characters: { edges: [{ node: { name: { full: "Mock Character" } }, voiceActors: [{ name: { full: "Mock Voice Actor" }, image: { large: null } }] }] },
  };
}

/** Mock TMDB genre lists (ids as on the real TMDB). */
const MOVIE_GENRES = [
  { id: 27, name: "Horror" },
  { id: 16, name: "Animation" },
  { id: 14, name: "Fantasy" },
  { id: 35, name: "Comedy" },
];
const TV_GENRES = [
  { id: 18, name: "Drama" },
  { id: 10765, name: "Sci-Fi & Fantasy" },
  { id: 35, name: "Comedy" },
];
const genreIds = (names, list) => names.map((n) => list.find((g) => g.name === n)?.id).filter(Boolean);

const DAY_MS = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
/** Episodes of a mock season; "airing" seasons are dated around today. */
function seasonEpisodes(show, n) {
  const spec = show.seasons[n];
  if (!spec) return null;
  const now = Date.now();
  const dates = spec === "airing" ? [now - 7 * DAY_MS, now, now + 7 * DAY_MS] : Array.from({ length: spec }, (_, i) => Date.UTC(2010, Math.min(8, i), 1));
  return dates.map((d, i) => ({
    episode_number: i + 1,
    name: `Mock Episode ${i + 1}`,
    overview: `(Mock data) What happens in episode ${i + 1}.`,
    air_date: isoDay(d),
    still_path: `/still-${show.id}-${n}-${i + 1}.png`,
  }));
}
function aniAiring(a) {
  const now = Math.floor(Date.now() / 1000);
  const nodes = a.airing ? [now - 14 * 86_400, now - 7 * 86_400, now - 3600, now + 7 * 86_400].map((t, i) => ({ episode: i + 1, airingAt: t })) : [];
  return { status: a.airing ? "RELEASING" : "FINISHED", episodes: a.airing ? 12 : 24, airingSchedule: { pageInfo: { hasNextPage: false }, nodes } };
}

/** @param {{ port?: number, apiKey?: string }} [options] */
export async function startMockMetadata(options = {}) {
  const { port = 0, apiKey = MOCK_TMDB_KEY } = options;
  let requests = 0;

  const server = createServer(async (req, res) => {
    requests++;
    const url = new URL(req.url ?? "/", "http://mock");
    const json = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    // Images: /t/p/<size>/<name>.png
    const img = url.pathname.match(/^\/t\/p\/(w\d+|original)\/([\w-]+)\.png$/);
    if (img) {
      const tall = img[2].startsWith("poster") || img[2].startsWith("profile");
      const png = solidPng(tall ? 40 : 64, tall ? 60 : 36, colourFor(img[2]));
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": png.length });
      return res.end(png);
    }

    // OpenSubtitles REST (under /opensubtitles/api/v1) and its file host
    if (url.pathname.startsWith("/opensubtitles/files/")) {
      const fileId = url.pathname.match(/(\d+)\.srt$/)?.[1];
      res.writeHead(200, { "Content-Type": "application/x-subrip" });
      return res.end(mockSrt(fileId));
    }
    if (url.pathname.startsWith("/opensubtitles/api/v1/")) {
      const osPath = url.pathname.slice("/opensubtitles/api/v1".length);
      // Like the real API: parameters must be sorted, or you get a redirect.
      const keys = [...url.searchParams.keys()];
      if (keys.join() !== [...keys].sort().join()) {
        res.writeHead(301, { Location: "/sorted-please" });
        return res.end();
      }
      if (req.headers["api-key"] !== MOCK_OPENSUBTITLES_KEY) return json(403, { message: "You cannot consume this service" });
      let body = {};
      if (req.method === "POST") {
        let raw = "";
        for await (const c of req) raw += c;
        body = raw ? JSON.parse(raw) : {};
      }
      if (osPath === "/infos/formats") return json(200, { data: { output_formats: ["srt"] } });
      if (osPath === "/login") {
        const ok = body.username === MOCK_OPENSUBTITLES_LOGIN.username && body.password === MOCK_OPENSUBTITLES_LOGIN.password;
        return ok ? json(200, { token: "mock-jwt", user: { allowed_downloads: 20 } }) : json(401, { message: "Error, invalid username/password" });
      }
      if (osPath === "/subtitles") {
        const langs = (url.searchParams.get("languages") ?? "").split(",");
        const hash = url.searchParams.get("moviehash");
        const data = MOCK_SUBTITLES.filter((s) => langs.includes(s.language) && (!s.hashOnly || hash)).map((s) => ({
          id: s.id,
          type: "subtitle",
          attributes: {
            language: s.language,
            release: s.release,
            download_count: s.downloads,
            hearing_impaired: false,
            moviehash_match: Boolean(s.hashOnly && hash),
            machine_translated: Boolean(s.machine),
            ai_translated: false,
            files: [{ file_id: s.fileId, file_name: `${s.release}.srt` }],
          },
        }));
        return json(200, { total_count: data.length, data });
      }
      if (osPath === "/download") {
        return json(200, { link: `http://${req.headers.host}/opensubtitles/files/${body.file_id}.srt`, remaining: 99 });
      }
      return json(404, { message: "Not found" });
    }

    // AniList GraphQL
    if (url.pathname === "/graphql" && req.method === "POST") {
      let body = "";
      for await (const c of req) body += c;
      const { query, variables } = JSON.parse(body);
      if (query.includes("Page(")) {
        // Trending queries have no search term, so every mock title matches.
        const found = ANIME.filter(
          (a) => [a.english, a.romaji].some((t) => matches(t, variables?.search)) && (!variables?.genre || a.genres.includes(variables.genre)),
        );
        return json(200, { data: { Page: { media: found.map(aniMedia) } } });
      }
      const a = ANIME.find((x) => x.id === variables.id);
      // Recommendations: every other mock anime.
      if (a && query.includes("recommendations")) {
        const nodes = ANIME.filter((x) => x.id !== a.id).map((x) => ({ mediaRecommendation: aniMedia(x) }));
        return json(200, { data: { Media: { recommendations: { nodes } } } });
      }
      if (a && query.includes("airingSchedule")) return json(200, { data: { Media: aniAiring(a) } });
      return a ? json(200, { data: { Media: aniMedia(a) } }) : json(200, { data: null, errors: [{ message: "Not Found.", status: 404 }] });
    }

    // TMDB
    if (!url.pathname.startsWith("/3/")) return json(404, { status_message: "Not found" });
    const key = url.searchParams.get("api_key") ?? req.headers.authorization?.replace(/^Bearer /, "");
    if (key !== apiKey) return json(401, { success: false, status_code: 7, status_message: "Invalid API key" });

    const path = url.pathname.slice(2);
    const q = url.searchParams.get("query");
    let m;
    if (path === "/authentication") return json(200, { success: true });
    if (path === "/trending/movie/week") {
      const list = [...MOVIES].sort((a, b) => b.popularity - a.popularity);
      return json(200, { results: list.map((x) => ({ ...movieResult(x), vote_average: 7.4, vote_count: 100 })) });
    }
    if (path === "/trending/tv/week") {
      const list = [...SHOWS].sort((a, b) => b.popularity - a.popularity);
      return json(200, { results: list.map((x) => ({ ...showResult(x), vote_average: 6.8, vote_count: 50 })) });
    }
    if (path === "/genre/movie/list") return json(200, { genres: MOVIE_GENRES });
    if (path === "/genre/tv/list") return json(200, { genres: TV_GENRES });
    // Recommendations: four other titles, ones sharing a genre first.
    if ((m = path.match(/^\/(movie|tv)\/(\d+)\/recommendations$/))) {
      const list = m[1] === "movie" ? MOVIES : SHOWS;
      const self = list.find((x) => x.id === Number(m[2]));
      if (!self) return json(404, { status_message: "Not found" });
      const others = list
        .filter((x) => x.id !== self.id)
        .sort((a, b) => Number(b.genres.some((g) => self.genres.includes(g))) - Number(a.genres.some((g) => self.genres.includes(g))));
      return json(200, { results: others.slice(0, 4).map(m[1] === "movie" ? movieResult : showResult) });
    }
    if ((m = path.match(/^\/discover\/(movie|tv)$/))) {
      const genres = m[1] === "movie" ? MOVIE_GENRES : TV_GENRES;
      const wanted = genres.find((g) => g.id === Number(url.searchParams.get("with_genres")))?.name;
      const list = (m[1] === "movie" ? MOVIES : SHOWS).filter((x) => !wanted || x.genres.includes(wanted)).sort((a, b) => b.popularity - a.popularity);
      return json(200, { results: list.map(m[1] === "movie" ? movieResult : showResult) });
    }
    if (path === "/search/movie") {
      const year = url.searchParams.get("primary_release_year");
      const found = MOVIES.filter((x) => matches(x.title, q) && (!year || x.date.startsWith(year)));
      return json(200, { results: found.map(movieResult) });
    }
    if (path === "/search/tv") {
      const year = url.searchParams.get("first_air_date_year");
      const found = SHOWS.filter((x) => matches(x.name, q) && (!year || x.date.startsWith(year)));
      return json(200, { results: found.map(showResult) });
    }
    if ((m = path.match(/^\/movie\/(\d+)$/))) {
      const movie = MOVIES.find((x) => x.id === Number(m[1]));
      if (!movie) return json(404, { status_message: "Not found" });
      return json(200, {
        ...movieResult(movie),
        tagline: "(Mock tagline)",
        genres: movie.genres.map((name) => ({ name })),
        vote_average: 7.4,
        vote_count: 100,
        runtime: movie.runtime,
        credits: credits(movie.id),
      });
    }
    if ((m = path.match(/^\/tv\/(\d+)$/))) {
      const show = SHOWS.find((x) => x.id === Number(m[1]));
      if (!show) return json(404, { status_message: "Not found" });
      return json(200, {
        ...showResult(show),
        genres: show.genres.map((name) => ({ name })),
        vote_average: 6.8,
        vote_count: 50,
        episode_run_time: [42],
        status: show.status,
        seasons: Object.keys(show.seasons).map((n) => ({ season_number: Number(n) })),
        credits: credits(show.id),
      });
    }
    if ((m = path.match(/^\/tv\/(\d+)\/season\/(\d+)$/))) {
      const show = SHOWS.find((x) => x.id === Number(m[1]));
      const episodes = show ? seasonEpisodes(show, Number(m[2])) : null;
      if (!episodes) return json(404, { status_message: "Not found" });
      return json(200, { episodes });
    }
    return json(404, { status_message: "Not found" });
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = server.address().port;
  const base = `http://127.0.0.1:${actual}`;
  return {
    tmdbApi: `${base}/3`,
    tmdbImages: `${base}/t/p`,
    anilistApi: `${base}/graphql`,
    openSubtitlesApi: `${base}/opensubtitles/api/v1`,
    host: `127.0.0.1:${actual}`,
    get requests() {
      return requests;
    },
    close: () => new Promise((resolve) => server.close(() => resolve(undefined))),
  };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const mock = await startMockMetadata({ port: Number(process.env.MOCK_METADATA_PORT ?? 8095) });
  console.log(`Mock TMDB at ${mock.tmdbApi} (API key "${MOCK_TMDB_KEY}"), images at ${mock.tmdbImages}, AniList at ${mock.anilistApi}`);
  console.log(`Mock OpenSubtitles at ${mock.openSubtitlesApi} (API key "${MOCK_OPENSUBTITLES_KEY}", login mockuser/mockpass)`);
}
