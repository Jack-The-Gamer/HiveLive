import { z } from "zod";

/** ISO 639-1 codes HiveLive recognises, with display names. "und" = unknown. */
export const LANGUAGES: Record<string, string> = {
  en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese",
  nl: "Dutch", sv: "Swedish", no: "Norwegian", da: "Danish", fi: "Finnish", pl: "Polish",
  ru: "Russian", uk: "Ukrainian", cs: "Czech", hu: "Hungarian", ro: "Romanian", el: "Greek",
  tr: "Turkish", ar: "Arabic", he: "Hebrew", hi: "Hindi", ja: "Japanese", ko: "Korean",
  zh: "Chinese", th: "Thai", vi: "Vietnamese", id: "Indonesian", ms: "Malay", hr: "Croatian",
  sr: "Serbian", bg: "Bulgarian", sk: "Slovak", sl: "Slovenian", et: "Estonian", lv: "Latvian",
  lt: "Lithuanian", fa: "Persian", und: "Unknown",
};

export const languageName = (code: string) => LANGUAGES[code] ?? code.toUpperCase();

/** Three-letter codes and English names seen in subtitle file names → ISO 639-1. */
const ALIASES: Record<string, string> = {
  eng: "en", english: "en", spa: "es", spanish: "es", esp: "es", fre: "fr", fra: "fr", french: "fr",
  ger: "de", deu: "de", german: "de", ita: "it", italian: "it", por: "pt", portuguese: "pt", pob: "pt",
  dut: "nl", nld: "nl", dutch: "nl", swe: "sv", swedish: "sv", nor: "no", norwegian: "no", dan: "da",
  danish: "da", fin: "fi", finnish: "fi", pol: "pl", polish: "pl", rus: "ru", russian: "ru", ukr: "uk",
  cze: "cs", ces: "cs", czech: "cs", hun: "hu", hungarian: "hu", rum: "ro", ron: "ro", romanian: "ro",
  gre: "el", ell: "el", greek: "el", tur: "tr", turkish: "tr", ara: "ar", arabic: "ar", heb: "he",
  hebrew: "he", hin: "hi", jpn: "ja", japanese: "ja", kor: "ko", korean: "ko", chi: "zh", zho: "zh",
  chinese: "zh", chs: "zh", cht: "zh", tha: "th", vie: "vi", ind: "id", may: "ms", hrv: "hr", srp: "sr",
  bul: "bg", slo: "sk", slk: "sk", slv: "sl", est: "et", lav: "lv", lit: "lt", per: "fa", fas: "fa",
};

export interface DetectedSubtitle {
  language: string;
  hearingImpaired: boolean;
  forced: boolean;
}

/**
 * Reads language and flags from subtitle file names, e.g.
 * "Movie.en.srt", "Movie.eng.sdh.srt", "Subs/2_English.srt", "English (Forced).srt".
 */
export function detectSubtitleFile(fileName: string): DetectedSubtitle {
  const base = fileName.replace(/\.(srt|vtt|ass|ssa|sub)$/i, "");
  const tokens = base.toLowerCase().split(/[\s._()[\]-]+/).filter(Boolean);
  const hearingImpaired = tokens.some((t) => t === "sdh" || t === "hi" || t === "cc");
  const forced = tokens.includes("forced");
  // The language is usually the last meaningful token; skip flags and track numbers.
  for (const t of [...tokens].reverse()) {
    if (["sdh", "hi", "cc", "forced", "full", "default"].includes(t) || /^\d+$/.test(t)) continue;
    if (t.length === 2 && LANGUAGES[t] && t !== "und") return { language: t, hearingImpaired, forced };
    if (ALIASES[t]) return { language: ALIASES[t], hearingImpaired, forced };
  }
  return { language: "und", hearingImpaired, forced };
}

// ---- WebVTT conversion ----

/** hh:mm:ss,ttt (SRT) or [hh:]mm:ss.ttt (WebVTT; FFmpeg leaves the hours out). */
const TIME = /(?:(\d{1,2}):)?(\d{2}):(\d{2})[,.](\d{3})/g;

const toMs = (h: string | undefined, m: string, s: string, ms: string) =>
  Number(h ?? 0) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(ms);

function format(totalMs: number): string {
  const t = Math.max(0, totalMs);
  const pad = (n: number, w = 2) => String(Math.floor(n)).padStart(w, "0");
  return `${pad(t / 3_600_000)}:${pad((t / 60_000) % 60)}:${pad((t / 1000) % 60)}.${pad(t % 1000, 3)}`;
}

/**
 * Converts SRT (or re-times WebVTT) to WebVTT for the browser's <track>, optionally shifting every cue by
 * `offsetMs`: to fix subtitles that drift (blueprint §15), and to match a stream that starts midway.
 * Cues that end up entirely before 0 are dropped; ones that straddle 0 start at 0.
 */
export function toWebVtt(text: string, offsetMs = 0): string {
  const body = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/^WEBVTT[^\n]*\n/, "").trim();
  const blocks = body.split(/\n{2,}/).flatMap((block) => {
    const lines = block.split("\n");
    const timing = lines.findIndex((l) => l.includes("-->"));
    if (timing === -1) return [block]; // NOTE/STYLE blocks etc. pass through
    const times = [...lines[timing]!.matchAll(TIME)].map((m) => toMs(m[1], m[2]!, m[3]!, m[4]!) + offsetMs);
    if (times.length >= 2 && times[1]! <= 0) return [];
    let i = 0;
    lines[timing] = lines[timing]!.replace(TIME, () => format(times[i++]!));
    return [lines.join("\n")];
  });
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}

/** Subtitle files are often not UTF-8 (older SRTs are usually Windows-1252). */
export function decodeSubtitle(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

// ---- API shapes ----

export const SUBTITLE_SOURCES = ["local", "embedded", "opensubtitles", "manual"] as const;
export type SubtitleSource = (typeof SUBTITLE_SOURCES)[number];

export interface SubtitleTrackView {
  id: string;
  language: string;
  label: string;
  source: SubtitleSource;
  hearingImpaired: boolean;
  forced: boolean;
}

export interface SubtitleSearchResult {
  /** OpenSubtitles file id, passed back to download. */
  fileId: string;
  language: string;
  release: string;
  downloadCount: number;
  hearingImpaired: boolean;
  /** True when OpenSubtitles matched this exact file by hash: the best sign it's in sync. */
  hashMatch: boolean;
  machineTranslated: boolean;
}

export const subtitleSearchQuerySchema = z.object({
  language: z
    .string()
    .regex(/^[a-z]{2}(,[a-z]{2})*$/, "Use two-letter language codes, e.g. en or en,fr")
    .optional(),
});

export const subtitleDownloadSchema = z.object({
  fileId: z.string().regex(/^\d+$/),
  /** From the search result, to name and label the track. */
  language: z.string().regex(/^[a-z]{2}$/).default("und"),
  hearingImpaired: z.boolean().default(false),
});

export const vttQuerySchema = z.object({
  /** Shift cues by this many milliseconds (negative = earlier). */
  offset: z.coerce.number().int().min(-600_000).max(600_000).default(0),
});

export const subtitleSettingsInputSchema = z.object({
  /** OpenSubtitles API key. Omit to keep the saved one. */
  apiKey: z.string().trim().min(10).max(200).optional(),
  /** Optional account login; raises the daily download limit. Empty username clears it. */
  username: z.string().trim().max(100).optional(),
  password: z.string().max(200).optional(),
  languages: z.array(z.string().regex(/^[a-z]{2}$/)).min(1).max(5),
  /** Download the best match in the first language automatically after organizing. */
  autoDownload: z.boolean(),
});
export type SubtitleSettingsInput = z.input<typeof subtitleSettingsInputSchema>;

export interface SubtitleSettingsView {
  configured: boolean;
  username: string | null;
  languages: string[];
  autoDownload: boolean;
}
