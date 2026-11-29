import { resolve } from "node:path";
import type { Prisma, PrismaClient } from "@hivelive/db";
import { LIBRARY_FOLDER_SETTING } from "@hivelive/shared";
import { isInside, type LibraryRoots } from "@hivelive/shared/node";
import type { KeyValueStore } from "./kv.js";

/** Tells every LibraryFolder (API and worker, in this process or another) to read the setting again. */
const CHANNEL = "hl:library-folder";

interface Saved {
  mediaRoot?: string;
  previous?: string[];
}

export interface LibraryFolderOptions {
  prisma: PrismaClient;
  kv: KeyValueStore;
  /** MEDIA_ROOT, or the data folder's media/ when it isn't set (resolveMediaRoot). */
  defaultPath: string;
  /** The environment variable that fixes the folder ("MEDIA_ROOT"), if it's set: Settings can't change it then. */
  lockedBy: string | null;
}

/**
 * The library folder (addendum 2, phase E): MEDIA_ROOT when set, else the folder chosen in first run or Settings,
 * else the data folder's media/. Earlier folders are remembered, so files organized there stay servable.
 */
export class LibraryFolder implements LibraryRoots {
  private root: string;
  private earlier: string[] = [];
  private unsubscribe: (() => Promise<void>) | null = null;

  private constructor(private readonly opts: LibraryFolderOptions) {
    this.root = resolve(opts.defaultPath);
  }

  static async load(opts: LibraryFolderOptions): Promise<LibraryFolder> {
    const folder = new LibraryFolder(opts);
    await folder.reload();
    folder.unsubscribe = await opts.kv.subscribe(CHANNEL, () => void folder.reload().catch(() => {}));
    return folder;
  }

  get lockedBy(): string | null {
    return this.opts.lockedBy;
  }

  get defaultPath(): string {
    return resolve(this.opts.defaultPath);
  }

  current(): string {
    return this.root;
  }

  previous(): string[] {
    return [...this.earlier];
  }

  rootOf(path: string): string | null {
    return [this.root, ...this.earlier].find((r) => isInside(path, r)) ?? null;
  }

  private async read(): Promise<Saved> {
    const row = await this.opts.prisma.appSetting.findUnique({ where: { key: LIBRARY_FOLDER_SETTING } });
    return (row?.value ?? {}) as Saved;
  }

  async reload(): Promise<void> {
    const saved = await this.read();
    const chosen = saved.mediaRoot ? resolve(saved.mediaRoot) : null;
    const previous = (saved.previous ?? []).map((p) => resolve(p));
    if (this.opts.lockedBy) {
      // The environment wins; a folder chosen earlier still holds library files.
      this.root = this.defaultPath;
      this.earlier = unique([...(chosen ? [chosen] : []), ...previous]).filter((p) => p !== this.root);
    } else {
      this.root = chosen ?? this.defaultPath;
      this.earlier = previous.filter((p) => p !== this.root);
    }
  }

  /** Organizes new files into `path` from now on. The folder must exist (the caller checks it). */
  async set(path: string): Promise<void> {
    if (this.opts.lockedBy) throw new Error(`The library folder is set by ${this.opts.lockedBy}.`);
    const next = resolve(path);
    const saved = await this.read();
    const was = saved.mediaRoot ? resolve(saved.mediaRoot) : this.defaultPath;
    const previous = unique([was, ...(saved.previous ?? []).map((p) => resolve(p))]).filter((p) => p !== next);
    const value = { mediaRoot: next, previous } as Prisma.InputJsonValue;
    await this.opts.prisma.appSetting.upsert({
      where: { key: LIBRARY_FOLDER_SETTING },
      create: { key: LIBRARY_FOLDER_SETTING, value },
      update: { value },
    });
    this.root = next;
    this.earlier = previous;
    await this.opts.kv.publish(CHANNEL, "changed");
  }

  async close(): Promise<void> {
    await this.unsubscribe?.();
    this.unsubscribe = null;
  }
}

const unique = (paths: string[]) => [...new Set(paths)];
