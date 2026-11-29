import { existsSync } from "node:fs";
import { access, constants, mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { LibraryFolder } from "@hivelive/runtime";
import type { CreateFolderInput, FolderCheck, FolderListing, LibraryFolderInput, LibraryFolderView } from "@hivelive/shared";
import { isInside } from "@hivelive/shared/node";
import { HttpError } from "../lib/errors.js";
import type { DownloadService } from "./download-service.js";

/** More than this in one folder and the browser lists the first ones only. */
const MAX_FOLDERS = 500;
/** Folders nobody picks a library in. */
const HIDDEN = /^(\.|\$)|^(System Volume Information|lost\+found|Recovery|Config\.Msi)$/i;
/** Where downloads go when they should be next to the library, on its drive. */
const DOWNLOADS_NAME = "HiveLive Downloads";

export interface LibraryFolderServiceDeps {
  folder: LibraryFolder;
  downloads: Pick<DownloadService, "builtinDownloadsPath" | "setBuiltinDownloadsPath">;
  /** HiveLive's own data folder: offered as a starting point in the folder browser. */
  dataDir?: string;
  platform?: NodeJS.Platform;
}

/**
 * The library folder in Settings and first run (addendum 2, phase E), and the folder browser the admin picks it
 * with. Admin-only: it shows the server's folder names.
 */
export class LibraryFolderService {
  constructor(private readonly deps: LibraryFolderServiceDeps) {}

  async view(): Promise<LibraryFolderView> {
    const { folder } = this.deps;
    return {
      mediaRoot: folder.current(),
      lockedBy: folder.lockedBy,
      defaultMediaRoot: folder.defaultPath,
      previous: folder.previous(),
      downloadsPath: await this.deps.downloads.builtinDownloadsPath(),
    };
  }

  /** Whether HiveLive can use the folder, and where downloads should go so finished files are linked. */
  async check(input: string): Promise<FolderCheck> {
    const path = resolve(input);
    const problem = await usable(input);
    const downloads = await this.deps.downloads.builtinDownloadsPath();
    let sameDrive: boolean | null = null;
    if (!problem && downloads) {
      if (isInside(path, downloads) || isInside(downloads, path)) {
        return { path, problem: "Choose a folder apart from the downloads folder.", exists: existsSync(path), sameDriveAsDownloads: null, suggestedDownloadsPath: null };
      }
      sameDrive = (await deviceOf(path)) === (await deviceOf(downloads));
    }
    const parent = dirname(path) === path ? path : dirname(path);
    return {
      path,
      problem,
      exists: existsSync(path),
      sameDriveAsDownloads: sameDrive,
      suggestedDownloadsPath: sameDrive === false ? join(parent, DOWNLOADS_NAME) : null,
    };
  }

  async save(input: LibraryFolderInput): Promise<LibraryFolderView> {
    const { folder } = this.deps;
    const path = resolve(input.mediaRoot);
    if (folder.lockedBy) {
      if (path !== folder.current()) {
        throw new HttpError(409, "LIBRARY_FOLDER_LOCKED", `The library folder is set by ${folder.lockedBy} and can't be changed here.`);
      }
    } else {
      const problem = await usable(input.mediaRoot);
      if (problem) throw new HttpError(400, "VALIDATION", problem, { mediaRoot: problem });
      await mkdir(path, { recursive: true });
      if (path !== folder.current()) await folder.set(path);
    }
    if (input.downloadsPath) {
      const downloads = resolve(input.downloadsPath);
      const problem = (await usable(input.downloadsPath)) ?? (isInside(downloads, path) || isInside(path, downloads) ? "Keep downloads apart from the library folder." : null);
      if (problem) throw new HttpError(400, "VALIDATION", problem, { downloadsPath: problem });
      await mkdir(downloads, { recursive: true });
      await this.deps.downloads.setBuiltinDownloadsPath(downloads);
    }
    return this.view();
  }

  /** Starting points: drives on Windows; /, home and mounted volumes elsewhere; and HiveLive's data folder. */
  private roots(): FolderListing["roots"] {
    const platform = this.deps.platform ?? process.platform;
    const roots: FolderListing["roots"] = [];
    if (platform === "win32") {
      for (let c = 65; c <= 90; c++) {
        const drive = `${String.fromCharCode(c)}:\\`;
        if (existsSync(drive)) roots.push({ name: drive, path: drive });
      }
    } else {
      roots.push({ name: "/", path: "/" });
      for (const mounts of ["/Volumes", "/mnt", "/media"]) if (existsSync(mounts)) roots.push({ name: mounts, path: mounts });
    }
    roots.push({ name: "Home", path: homedir() });
    if (this.deps.dataDir) roots.push({ name: "HiveLive data", path: resolve(this.deps.dataDir) });
    return roots;
  }

  /** One folder's subfolders, or just the starting points when no path is given. */
  async list(input?: string): Promise<FolderListing> {
    const roots = this.roots();
    if (!input) return { path: null, parent: null, folders: [], roots, truncated: false };
    if (!isAbsolute(input)) throw new HttpError(400, "VALIDATION", "Enter a full folder path.");
    const path = resolve(input);
    let entries: import("node:fs").Dirent[];
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const message = code === "ENOENT" ? "That folder doesn't exist." : code === "ENOTDIR" ? "That's a file, not a folder." : "HiveLive can't open that folder.";
      throw new HttpError(400, "FOLDER_UNREADABLE", message);
    }
    const folders: FolderListing["folders"] = [];
    for (const entry of entries) {
      if (HIDDEN.test(entry.name)) continue;
      const full = join(path, entry.name);
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && (await stat(full).then((s) => s.isDirectory(), () => false)));
      if (isDir) folders.push({ name: entry.name, path: full });
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const parent = dirname(path) === path ? null : dirname(path);
    return { path, parent, folders: folders.slice(0, MAX_FOLDERS), roots, truncated: folders.length > MAX_FOLDERS };
  }

  async createFolder(input: CreateFolderInput): Promise<{ path: string }> {
    if (!isAbsolute(input.parent)) throw new HttpError(400, "VALIDATION", "Enter a full folder path.");
    const parent = resolve(input.parent);
    const path = join(parent, input.name);
    // The name can't climb out (the schema refuses separators); this makes sure.
    if (dirname(path) !== parent || basename(path) !== input.name) throw new HttpError(400, "VALIDATION", "That name can't be used.", { name: "That name can't be used." });
    try {
      await mkdir(path);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        const message = code === "ENOENT" ? "The folder it goes in doesn't exist." : "HiveLive can't create a folder there.";
        throw new HttpError(400, "FOLDER_NOT_CREATED", message, { name: message });
      }
    }
    return { path };
  }
}

/** Why a folder can't be used (null if it can): it must be a full path, and writable or creatable. */
async function usable(input: string): Promise<string | null> {
  if (!isAbsolute(input)) return "Enter a full folder path.";
  const path = resolve(input);
  const info = await stat(path).catch(() => null);
  if (info && !info.isDirectory()) return "That's a file, not a folder.";
  if (info) return (await writable(path)) ? null : "HiveLive can't write to that folder.";
  // Not there yet: it will be created inside the nearest folder that exists.
  const existing = await nearestExisting(path);
  if (!existing) return "That drive or folder doesn't exist.";
  return (await access(existing, constants.W_OK).then(() => true, () => false)) ? null : `HiveLive can't create folders in ${existing}.`;
}

/** Writes and removes a file: access() isn't reliable for folders on Windows. */
async function writable(dir: string): Promise<boolean> {
  const probe = join(dir, `.hivelive-write-test-${process.pid}-${Date.now()}`);
  try {
    await writeFile(probe, "");
    await unlink(probe);
    return true;
  } catch {
    return false;
  }
}

async function nearestExisting(path: string): Promise<string | null> {
  let current = path;
  for (;;) {
    const info = await stat(current).catch(() => null);
    if (info?.isDirectory()) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** The device (drive, filesystem) a path is on, from its nearest existing folder: hardlinks only work within one. */
async function deviceOf(path: string): Promise<number | null> {
  const existing = await nearestExisting(path);
  return existing ? (await stat(existing)).dev : null;
}
