import { constants } from "node:fs";
import { copyFile, link, mkdir, readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isVideoFile } from "@hivelive/shared";

/** A problem the user can understand and maybe fix; shown on the download. */
export class OrganizeError extends Error {}

export interface VideoFile {
  path: string;
  sizeBytes: number;
}

const SAMPLE_MAX_BYTES = 300 * 1024 ** 2;
const isSample = (path: string, size: number) =>
  size < SAMPLE_MAX_BYTES && /(^|[\W_])(sample|trailer)([\W_]|$)/i.test(basename(path));

/** Video files in a download (a single file or a folder tree), minus samples and trailers. */
export async function findVideoFiles(path: string): Promise<VideoFile[]> {
  const info = await stat(path);
  if (info.isFile()) return isVideoFile(path) ? [{ path, sizeBytes: info.size }] : [];

  const out: VideoFile[] = [];
  for (const entry of await readdir(path, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !isVideoFile(entry.name)) continue;
    const full = join(entry.parentPath, entry.name);
    const { size } = await stat(full);
    if (!isSample(full, size)) out.push({ path: full, sizeBytes: size });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const SUBTITLE_EXT = /\.(srt|vtt)$/i;

/** Subtitle files (SRT/WebVTT) anywhere in a download folder. */
export async function findSubtitleFiles(path: string): Promise<string[]> {
  const info = await stat(path);
  if (info.isFile()) return [];
  const entries = await readdir(path, { withFileTypes: true, recursive: true });
  return entries
    .filter((e) => e.isFile() && SUBTITLE_EXT.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

export type PlaceResult = "hardlink" | "copy" | "exists";

/**
 * Puts `src` at `dest`. Prefers a hardlink: no extra disk space, and qBittorrent keeps seeding the
 * original (blueprint §15). Falls back to copying across filesystems/drives.
 */
export async function placeFile(src: string, dest: string): Promise<PlaceResult> {
  await mkdir(dirname(dest), { recursive: true });

  const existing = await stat(dest).catch(() => null);
  if (existing) {
    const source = await stat(src);
    if (existing.size === source.size) return "exists";
    throw new OrganizeError(`A different file already exists at ${dest}`);
  }

  try {
    await link(src, dest);
    return "hardlink";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EXDEV" || code === "EPERM" || code === "ENOTSUP" || code === "EINVAL") {
      await copyFile(src, dest, constants.COPYFILE_EXCL);
      return "copy";
    }
    throw err;
  }
}
