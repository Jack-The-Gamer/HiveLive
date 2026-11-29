/**
 * `--apply-update <folder>` (addendum 4): run by a newly downloaded portable build to swap itself into the
 * folder of the HiveLive that downloaded it.
 *   1. Ask that HiveLive to stop (its stop pipe), and wait until it has.
 *   2. Move the folder's app files to <folder>/.previous/, and copy this build's in.
 *   3. Start it (--background) and wait until it answers.
 *   4. If it doesn't within 3 minutes, stop it, put the old files back and start those.
 * Only node: modules and the light control/packaged helpers, so it runs before the server's modules load.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isListening, requestStop } from "./control.js";
import { isRunning, PACKAGE_MARKER } from "./packaged.js";

export const PREVIOUS = ".previous";

export interface ApplyUpdateOptions {
  /** This new build's folder. */
  source: string;
  /** The installed HiveLive's folder, updated in place. */
  target: string;
  /** Its stop pipe (controlPath of its data folder). */
  control: string;
  /** Where it answers once started (healthUrl). */
  health: string;
  log: (message: string) => void;
  /**
   * The environment this helper was launched with, for starting HiveLive. Not process.env: main.ts filled that
   * with the defaults of the build that was there before (HIVELIVE_VERSION among them).
   */
  env: NodeJS.ProcessEnv;
  /** How long the updated HiveLive gets to answer. */
  startTimeoutMs?: number;
  /** Starts the HiveLive in `folder` (default: its node and main.js with --background). Test hook. */
  start?: (folder: string) => Promise<void>;
  platform?: NodeJS.Platform;
}

/** The build folder this file runs from (app/src/apply-update.js → the folder). */
export function ownBuildFolder(here = fileURLToPath(import.meta.url)): string {
  return resolve(dirname(here), "..", "..");
}

export async function applyUpdate(opts: ApplyUpdateOptions): Promise<"updated" | "restored"> {
  const { source, target, control, health, log } = opts;
  const platform = opts.platform ?? process.platform;
  const start = opts.start ?? ((folder: string) => startFolder(folder, opts.env, platform));
  if (resolve(source) === resolve(target)) throw new Error("The update and the installed HiveLive are the same folder.");
  if (!existsSync(join(source, PACKAGE_MARKER)) || !existsSync(join(target, PACKAGE_MARKER))) {
    throw new Error(`Both ${source} and ${target} must be HiveLive builds.`);
  }

  log(`Stopping the HiveLive in ${target}`);
  await requestStop(control, 120_000);

  const names = readdirSync(source).filter((n) => n !== PREVIOUS);
  const previous = join(target, PREVIOUS);
  rmSync(previous, { recursive: true, force: true });
  mkdirSync(previous, { recursive: true });
  const moved: string[] = [];
  try {
    for (const name of names) {
      if (!existsSync(join(target, name))) continue;
      await retry(() => renameSync(join(target, name), join(previous, name)));
      moved.push(name);
    }
    log(`Copying the new files into ${target}`);
    for (const name of names) cpSync(join(source, name), join(target, name), { recursive: true });
  } catch (err) {
    log(`Couldn't replace the files (${(err as Error).message}); putting the old ones back`);
    await restore(target, names, moved);
    await start(target);
    throw err;
  }

  log("Starting the updated HiveLive");
  await start(target);
  if (await answers(health, opts.startTimeoutMs ?? 180_000)) {
    rmSync(previous, { recursive: true, force: true });
    log("Updated.");
    return "updated";
  }

  log("The updated HiveLive didn't answer; putting the old version back");
  if (await isListening(control)) await requestStop(control, 120_000).catch(() => {});
  await restore(target, names, moved);
  await start(target);
  return "restored";
}

/** Removes the new files and moves the old ones back from .previous/. */
async function restore(target: string, names: string[], moved: string[]): Promise<void> {
  const previous = join(target, PREVIOUS);
  for (const name of names) await retry(() => rmSync(join(target, name), { recursive: true, force: true }));
  for (const name of moved) await retry(() => renameSync(join(previous, name), join(target, name)));
  rmSync(previous, { recursive: true, force: true });
}

async function answers(health: string, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await isRunning(health)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

/** Windows can hold a file for a moment after its process exits (or while a virus scanner reads it). */
async function retry(fn: () => void, attempts = 20): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return fn();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i >= attempts || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code ?? "")) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** Runs the folder's HiveLive with --background, which starts it detached and returns. */
function startFolder(folder: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<void> {
  const node = join(folder, platform === "win32" ? "node.exe" : "node");
  return new Promise((resolvePromise, reject) => {
    const child = spawn(node, [join(folder, "app", "src", "main.js"), "--background"], {
      cwd: join(folder, "app"),
      stdio: "inherit",
      windowsHide: true,
      env: { ...env, HIVELIVE_HOME: folder },
    });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolvePromise() : reject(new Error(`starting HiveLive exited with ${code}`))));
  });
}
