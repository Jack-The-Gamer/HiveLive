import { extname, join } from "node:path";
import type { MediaType } from "@hivelive/shared";

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Makes a string safe as one path segment on Windows, macOS and Linux. */
export function sanitizeSegment(name: string): string {
  let s = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
  if (!s) s = "Untitled";
  if (WINDOWS_RESERVED.test(s)) s = `${s}_`;
  return s.slice(0, 150).trim();
}

const pad = (n: number) => String(n).padStart(2, "0");

const TYPE_FOLDER: Record<MediaType, string> = { MOVIE: "Movies", TV: "TV", ANIME: "Anime" };

/** Movies/Dune Part Two (2024)/Dune Part Two (2024) - 2160p.mkv  (blueprint §19.2) */
export function moviePath(root: string, m: { title: string; year: number | null; quality: string | null; sourceFile: string }) {
  const base = sanitizeSegment(m.year ? `${m.title} (${m.year})` : m.title);
  const file = `${base}${m.quality ? ` - ${m.quality}` : ""}${extname(m.sourceFile).toLowerCase()}`;
  return join(root, TYPE_FOLDER.MOVIE, base, sanitizeSegment(file));
}

/** TV/Severance/Season 01/Severance - S01E02.mkv  (or Anime/...) */
export function episodePath(
  root: string,
  e: { type: "TV" | "ANIME"; show: string; season: number; episodes: number[]; sourceFile: string },
) {
  const show = sanitizeSegment(e.show);
  const code = `S${pad(e.season)}${e.episodes.map((n) => `E${pad(n)}`).join("")}`;
  const file = sanitizeSegment(`${show} - ${code}${extname(e.sourceFile).toLowerCase()}`);
  return join(root, TYPE_FOLDER[e.type], show, `Season ${pad(e.season)}`, file);
}
