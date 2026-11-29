/**
 * Running from a packaged build (scripts/package.mjs): the launcher sets HIVELIVE_HOME to the bundle's folder,
 * which holds node, app/, web/ and ffmpeg/bin/. These helpers turn that into defaults, so an installed HiveLive needs
 * no settings at all. Anything already set in the environment (or DATA_DIR/settings.env) wins.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Written by scripts/package.mjs at the top of a packaged build. */
export const PACKAGE_MARKER = "hivelive-package.json";

/**
 * The packaged build this is running from, if any: HIVELIVE_HOME (set by the launchers), or the build folder
 * found from this file's place in it (app/src/), for shortcuts and installers that run node directly.
 */
export function packagedHome(env: NodeJS.ProcessEnv = process.env, here = fileURLToPath(import.meta.url)): string | null {
  if (env.HIVELIVE_HOME) return env.HIVELIVE_HOME;
  const root = resolve(dirname(here), "..", "..");
  return existsSync(join(root, PACKAGE_MARKER)) ? root : null;
}

/** Where an installed HiveLive keeps its data by default: the usual per-user place on each OS. */
export function defaultDataDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "HiveLive");
  if (platform === "darwin") return join(home, "Library", "Application Support", "HiveLive");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "hivelive");
}

/** Defaults for a packaged build in `home`; only what the files there provide. */
export function packagedDefaults(home: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const exe = platform === "win32" ? ".exe" : "";
  const defaults: Record<string, string> = {
    NODE_ENV: "production",
    // The same port as the Docker setup.
    API_PORT: "8080",
  };
  const web = join(home, "web");
  if (existsSync(join(web, "index.html"))) defaults.WEB_ROOT = web;
  try {
    const marker = JSON.parse(readFileSync(join(home, PACKAGE_MARKER), "utf8")) as { version?: string };
    if (marker.version) defaults.HIVELIVE_VERSION = marker.version;
  } catch {
    // No marker (HIVELIVE_HOME set by hand): the version shows as unknown.
  }
  const ffmpeg = join(home, "ffmpeg", "bin", `ffmpeg${exe}`);
  const ffprobe = join(home, "ffmpeg", "bin", `ffprobe${exe}`);
  if (existsSync(ffmpeg) && existsSync(ffprobe)) {
    defaults.FFMPEG_PATH = ffmpeg;
    defaults.FFPROBE_PATH = ffprobe;
  }
  return defaults;
}

/**
 * Folders inside the data folder, unless set on their own (the Docker image and older .env files set them). The
 * library folder's default has its own name: MEDIA_ROOT set means it's fixed, and Settings can't change it.
 */
export function dataFolderDefaults(dataDir: string): Record<string, string> {
  return {
    HIVELIVE_DEFAULT_MEDIA_ROOT: join(dataDir, "media"),
    DOWNLOADS_ROOT: join(dataDir, "downloads"),
    CACHE_ROOT: join(dataDir, "cache"),
    PLUGINS_DIR: join(dataDir, "plugins"),
  };
}

/** Sets each variable that isn't set yet. */
export function applyDefaults(env: NodeJS.ProcessEnv, defaults: Record<string, string>): void {
  for (const [key, value] of Object.entries(defaults)) if (!env[key]) env[key] = value;
}

/** The address to open in a browser for a server listening on host:port. */
export function browserUrl(host: string, port: number): string {
  const local = host === "0.0.0.0" || host === "::" || host === "127.0.0.1" || host === "::1" ? "localhost" : host;
  return `http://${local.includes(":") ? `[${local}]` : local}:${port}`;
}

/**
 * Where to check whether HiveLive answers, for a server listening on host:port. Not "localhost": Windows resolves
 * that to ::1 first, and Node's fetch doesn't fall back to 127.0.0.1 the way browsers do.
 */
export function healthUrl(host: string, port: number): string {
  const target = host === "0.0.0.0" || host === "" || host === "localhost" ? "127.0.0.1" : host === "::" ? "::1" : host;
  return `http://${target.includes(":") ? `[${target}]` : target}:${port}`;
}

/** Opens a URL in the default browser. Best effort: a headless machine just has nothing to open it with. */
export function openBrowser(url: string, platform: NodeJS.Platform = process.platform): void {
  const [cmd, args] =
    // start's first quoted argument is a window title; Node passes "" for the empty one.
    platform === "win32" ? ["cmd", ["/c", "start", "", url]] : platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Nothing to open it with.
  }
}

/** Whether a HiveLive is already answering at this address (a second launch then just opens it). */
export async function isRunning(url: string): Promise<boolean> {
  try {
    // Generous: a HiveLive that's just started can be busy (checking GPU encoders, catching up on jobs).
    const res = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}
