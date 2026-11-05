import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The monorepo root (the folder with pnpm-workspace.yaml), or null outside the repo (e.g. in Docker). */
export function findWorkspaceRoot(startDir: string = process.cwd()): string | null {
  let dir = startDir;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The organized library folder (blueprint §19.2). MEDIA_ROOT may be relative, in which case it's
 * resolved against the repo root so the API and worker agree regardless of their working directory.
 */
export function resolveMediaRoot(env: NodeJS.ProcessEnv = process.env): string {
  return resolveDataPath(env.MEDIA_ROOT || "./data/media");
}

/** Absolute paths stay as they are; relative ones are taken from the repo root (or cwd outside it). */
export function resolveDataPath(configured: string): string {
  if (isAbsolute(configured)) return resolve(configured);
  return resolve(findWorkspaceRoot() ?? process.cwd(), configured);
}

/** True if `child` is `parent` or inside it. Guards every file operation on user-influenced paths. */
export function isInside(child: string, parent: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const normalize = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "");

/** Translates a path as the download client reports it into one this machine can open. */
export function mapRemotePath(path: string, mapping: { remotePath: string | null; localPath: string | null } | null): string {
  if (!mapping?.remotePath || !mapping.localPath) return path;
  const from = normalize(mapping.remotePath);
  const p = normalize(path);
  const caseInsensitive = process.platform === "win32" || /^[a-z]:/i.test(from);
  const matches = caseInsensitive ? p.toLowerCase().startsWith(from.toLowerCase()) : p.startsWith(from);
  if (!matches || (p.length > from.length && p[from.length] !== "/")) return path;
  const rest = p.slice(from.length).replace(/^\//, "");
  return rest ? join(mapping.localPath, ...rest.split("/")) : mapping.localPath;
}

export { sep };
