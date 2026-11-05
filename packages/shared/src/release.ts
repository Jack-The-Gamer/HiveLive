import { parseQuality, type Quality } from "./search.js";

export interface ParsedRelease {
  title: string;
  year: number | null;
  season: number | null;
  /** One or more episodes (e.g. S01E01E02). Empty for movies and whole-season packs. */
  episodes: number[];
  /** "[Group] Show - 05" style anime release, numbered by absolute episode. */
  isAnimeStyle: boolean;
  quality: Quality | null;
}

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|mov|webm|ts|wmv)$/i;

/** Tokens that mark the end of the title in scene/P2P release names. */
const STOP_TOKENS =
  /\b(2160p|1080[pi]|720p|480p|576p|4k|uhd|hdr10?|dv|bluray|blu-ray|bdrip|brrip|web-?dl|web-?rip|webrip|web|hdtv|dvdrip|dvd|remux|x264|x265|h\.?264|h\.?265|hevc|avc|aac|ac3|dts|ddp?5\.1|atmos|proper|repack|extended|unrated|remastered|restored|imax|multi|dual[ .-]audio)\b/i;

function cleanTitle(raw: string): string {
  return raw
    .replace(/[._]+/g, " ")
    .replace(/\s*[-([{]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Best-effort parser for torrent/release names, e.g.
 *   "Night.of.the.Living.Dead.1968.1080p.BluRay.x264"  → movie, 1968
 *   "Severance.S01E02.Half.Loop.1080p.WEB"            → TV S1E2
 *   "Severance Season 2 Complete 1080p"                → TV S2 pack
 *   "[SubsPlease] Frieren - 05 (1080p) [ABCD1234]"     → anime ep 5
 */
export function parseRelease(name: string): ParsedRelease {
  const quality = parseQuality(name);
  let s = name.replace(VIDEO_EXT, "");

  // Anime: "[Group] Title - 05 (1080p)" or "[Group] Title - 05v2 [hash]"
  const anime = s.match(/^\s*\[[^\]]+\]\s*(.+?)\s+-\s+(\d{1,4})(?:v\d)?(?=\s|\[|\(|$)/);
  if (anime) {
    const title = cleanTitle(anime[1]!.replace(/\s*\(\d{4}\)\s*$/, ""));
    const seasonInTitle = title.match(/\s+S(\d{1,2})$/i);
    return {
      title: seasonInTitle ? title.slice(0, seasonInTitle.index).trim() : title,
      year: null,
      season: seasonInTitle ? Number(seasonInTitle[1]) : 1,
      episodes: [Number(anime[2])],
      isAnimeStyle: true,
      quality,
    };
  }

  // Strip leading "[Group]" tags used outside anime too.
  s = s.replace(/^\s*(\[[^\]]*\]\s*)+/, "");

  // TV: S01E02, S01E02E03, S01E02-E03, 1x02
  const sxe = s.match(/\bS(\d{1,2})[ ._-]?E(\d{1,3})((?:[ ._-]?-?E\d{1,3})*)\b/i) ?? null;
  const nxn = sxe ? null : s.match(/\b(\d{1,2})x(\d{2,3})\b/);
  const pack = sxe || nxn ? null : s.match(/\b(?:S(\d{1,2})(?!\d)|Season[ ._-]?(\d{1,2}))\b/i);

  let cut = s.length;
  let season: number | null = null;
  const episodes: number[] = [];

  if (sxe) {
    season = Number(sxe[1]);
    episodes.push(Number(sxe[2]));
    for (const m of (sxe[3] ?? "").matchAll(/E(\d{1,3})/gi)) episodes.push(Number(m[1]));
    cut = sxe.index!;
  } else if (nxn) {
    season = Number(nxn[1]);
    episodes.push(Number(nxn[2]));
    cut = nxn.index!;
  } else if (pack) {
    season = Number(pack[1] ?? pack[2]);
    cut = pack.index!;
  }

  // Year: the last plausible year before the cut/stop tokens (titles like "2001 A Space Odyssey 1968").
  const head = s.slice(0, cut);
  const stop = head.match(STOP_TOKENS);
  const beforeStop = stop ? head.slice(0, stop.index) : head;
  const years = [...beforeStop.matchAll(/(?:^|[ ._(\[-])((?:19|20)\d{2})(?=$|[ ._)\]-])/g)];
  const yearMatch = years.at(-1);
  // Where the year's digits start (the match may include one separator before them).
  const yearStart = yearMatch ? yearMatch.index! + (yearMatch[0].length - yearMatch[1]!.length) : -1;
  // A year with nothing before it is the title itself ("1917", "2012").
  const yearIsTitle = yearMatch !== undefined && cleanTitle(beforeStop.slice(0, yearStart)) === "";
  const year = yearMatch && !yearIsTitle ? Number(yearMatch[1]) : null;

  const titleEnd = year !== null ? yearStart : beforeStop.length;
  const title = cleanTitle(beforeStop.slice(0, titleEnd).replace(/[([]\s*$/, "")) || cleanTitle(s);

  return { title, year, season, episodes, isAnimeStyle: false, quality };
}

export function isVideoFile(fileName: string): boolean {
  return VIDEO_EXT.test(fileName);
}
