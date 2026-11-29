import { z } from "zod";

/**
 * First run (addendum 2, phase E): after the admin account, a short setup for the admin: the library folder,
 * an indexer and the TMDB key, then Search. Every step can be skipped and changed later in Settings.
 */
export const FIRST_RUN_SETTING = "firstRun";
/** The library folder chosen in the browser, and the earlier ones whose files are still served. */
export const LIBRARY_FOLDER_SETTING = "libraryFolder";

export interface FirstRunView {
  /** The admin hasn't finished (or skipped) first-run setup yet. */
  pending: boolean;
}

const folderPath = z.string().trim().min(1, "Choose a folder").max(1000);

export const libraryFolderInputSchema = z.object({
  mediaRoot: folderPath,
  /** Where the built-in client saves downloads from now on; leave out to keep it as it is. */
  downloadsPath: folderPath.nullable().optional(),
});
export type LibraryFolderInput = z.infer<typeof libraryFolderInputSchema>;

export interface LibraryFolderView {
  /** Where new files are organized. */
  mediaRoot: string;
  /** The environment variable that fixes the folder (MEDIA_ROOT, e.g. in Docker), or null if it can be changed here. */
  lockedBy: string | null;
  /** The folder used when none is chosen. */
  defaultMediaRoot: string;
  /** Earlier library folders: files organized there stay in the library. */
  previous: string[];
  /** The built-in client's download folder, or null when qBittorrent or Transmission downloads. */
  downloadsPath: string | null;
}

export const folderCheckSchema = z.object({ mediaRoot: folderPath });

/** What choosing a folder would mean, before saving it. */
export interface FolderCheck {
  path: string;
  /** Null when HiveLive can use it (it exists and is writable, or can be created). */
  problem: string | null;
  exists: boolean;
  /**
   * Whether downloads are on the same drive, so finished files are linked rather than copied. Null when an
   * external client downloads (HiveLive can't tell).
   */
  sameDriveAsDownloads: boolean | null;
  /** Where downloads should go so they are on the same drive, when they aren't. */
  suggestedDownloadsPath: string | null;
}

export const folderListQuerySchema = z.object({ path: z.string().max(1000).optional() });

/** One level of the server's folders, for the folder browser (admin-only). */
export interface FolderListing {
  /** The folder listed, or null for the list of drives/starting points. */
  path: string | null;
  /** One level up, or null at a drive's root (go back to the starting points). */
  parent: string | null;
  folders: { name: string; path: string }[];
  /** Drives (Windows) or starting points (/, home, the data folder), always included. */
  roots: { name: string; path: string }[];
  /** Folders left out because there were too many to list. */
  truncated: boolean;
}

export const createFolderSchema = z.object({
  parent: folderPath,
  name: z
    .string()
    .trim()
    .min(1, "Enter a name")
    .max(200)
    .refine((n) => !/[\\/:*?"<>|\u0000-\u001f]/.test(n) && n !== "." && n !== "..", "Letters, numbers, spaces and - _ . ( ) only"),
});
export type CreateFolderInput = z.infer<typeof createFolderSchema>;
