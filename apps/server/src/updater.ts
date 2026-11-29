/**
 * Installing an update from inside the app (addendum 4): which kind of install this is, which release file
 * updates it, and handing that file over. The API's UpdateService downloads and verifies the file first.
 *   - Windows installer: runs the new setup.exe silently; it stops HiveLive (--stop), replaces it and starts it.
 *   - Portable folder: unpacks the new build and runs its --apply-update (apply-update.ts), which stops this
 *     HiveLive, swaps the files and starts it again.
 *   - Everything else: says how to update.
 */
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { InstallKind } from "@hivelive/shared";
import type { UpdateInstaller } from "@hivelive/api/app";
import { PACKAGE_MARKER } from "./packaged.js";

export interface InstallInfo {
  kind: InstallKind;
  /** The packaged build's folder, for windows-installer, portable, macos-app and deb. */
  home: string | null;
  /** The release's names for this OS and CPU (hivelive-package.json, or this process's). */
  os: string;
  arch: string;
}

const OS_NAMES: Record<string, string> = { win32: "windows", darwin: "macos", linux: "linux" };

/** How this HiveLive was installed. */
export function detectInstall(home: string | null, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): InstallInfo {
  let os = OS_NAMES[platform] ?? platform;
  let arch: string = process.arch;
  if (home) {
    try {
      const marker = JSON.parse(readFileSync(join(home, PACKAGE_MARKER), "utf8")) as { os?: string; arch?: string };
      os = marker.os ?? os;
      arch = marker.arch ?? arch;
    } catch {
      // No marker (HIVELIVE_HOME set by hand): this process's OS and CPU.
    }
  }
  const info = (kind: InstallKind): InstallInfo => ({ kind, home, os, arch });
  if (env.HIVELIVE_INSTALL === "docker") return info("docker");
  if (!home) return info("source");
  const normalized = home.replace(/\\/g, "/");
  // Inno Setup's uninstaller sits next to what it installed.
  if (platform === "win32" && existsSync(join(home, "unins000.exe"))) return info("windows-installer");
  if (platform === "darwin" && normalized.includes(".app/Contents/Resources")) return info("macos-app");
  if (platform === "linux" && (normalized === "/opt/hivelive" || normalized.startsWith("/opt/hivelive/"))) return info("deb");
  return info("portable");
}

function writable(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    accessSync(join(dir, "app"), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export interface UpdaterOptions {
  install: InstallInfo;
  dataDir: string;
  /**
   * The environment HiveLive was launched with (main.ts's launchEnv), for what the update starts. Not
   * process.env: that holds this version's packaged defaults, HIVELIVE_VERSION among them.
   */
  env: NodeJS.ProcessEnv;
  log: (message: string) => void;
  platform?: NodeJS.Platform;
}

/** The UpdateInstaller apps/server gives the API. */
export function createUpdater({ install, dataDir, env, log, platform = process.platform }: UpdaterOptions): UpdateInstaller {
  const { kind, home, os, arch } = install;
  const releases = "the release page (Settings → Updates → What's new and downloads)";
  const updateLog = () => {
    mkdirSync(join(dataDir, "logs"), { recursive: true });
    return join(dataDir, "logs", "update.log");
  };

  const assetName = (version: string): string | null => {
    if (kind === "windows-installer") return arch === "x64" ? `hivelive-${version}-windows-x64-setup.exe` : null;
    if (kind === "portable") return `hivelive-${version}-${os}-${arch}.${os === "windows" ? "zip" : "tar.gz"}`;
    return null;
  };

  const manual = (version: string): string | null => {
    switch (kind) {
      case "windows-installer":
        return arch === "x64" ? null : `There's no Windows installer for ${arch}. Download the new version from ${releases}.`;
      case "portable":
        return home && writable(home)
          ? null
          : `HiveLive can't write to its folder (${home}). Download ${assetName(version)} from ${releases} and replace the folder's contents.`;
      case "macos-app":
        return `Download hivelive-${version}-macos-${arch}.dmg from ${releases}, then drag HiveLive into Applications, replacing the old one. Your data stays where it is.`;
      case "deb": {
        const debArch = arch === "x64" ? "amd64" : arch;
        return `Download hivelive_${version}_${debArch}.deb from ${releases}, then run: sudo apt install ./hivelive_${version}_${debArch}.deb && systemctl --user restart hivelive`;
      }
      case "docker":
        return "Update the image where HiveLive's compose file is: docker compose pull && docker compose up -d. Your data stays in its volume.";
      case "source":
        return "This HiveLive runs from a checkout: git pull, pnpm install, then restart it.";
    }
  };

  const apply = async (file: string, version: string): Promise<void> => {
    if (kind === "windows-installer") {
      log(`Installing HiveLive ${version}: running ${file}`);
      // The installer stops this HiveLive (--stop), replaces it, and starts it again (/RELAUNCH=1).
      await spawnDetached(file, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/RELAUNCH=1", `/LOG=${updateLog()}`], updateLog(), { env });
      return;
    }
    if (kind !== "portable" || !home) throw new Error("This HiveLive can't update itself.");

    // Unpack next to the download, then let the new build swap itself in.
    const staging = join(dataDir, "updates", `hivelive-${version}`);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    log(`Installing HiveLive ${version}: unpacking ${file}`);
    await run(tarCommand(platform), ["-xf", file, "-C", staging]);
    const folder = readdirSync(staging).map((n) => join(staging, n)).find((p) => existsSync(join(p, PACKAGE_MARKER)));
    if (!folder) throw new Error("the download has no HiveLive build in it");
    const marker = JSON.parse(readFileSync(join(folder, PACKAGE_MARKER), "utf8")) as { version?: string; os?: string; arch?: string };
    if (marker.version !== version || marker.os !== os || marker.arch !== arch) {
      throw new Error(`the download is HiveLive ${marker.version} for ${marker.os}-${marker.arch}, not ${version} for ${os}-${arch}`);
    }
    const node = join(folder, platform === "win32" ? "node.exe" : "node");
    log(`Installing HiveLive ${version}: handing over to the new build (log: ${updateLog()})`);
    await spawnDetached(node, [join(folder, "app", "src", "main.js"), "--apply-update", home], updateLog(), {
      cwd: join(folder, "app"),
      // The helper must find this HiveLive's data folder (and so its stop pipe and settings) and its folder.
      env: { ...env, DATA_DIR: dataDir, HIVELIVE_HOME: home },
    });
  };

  return { kind, assetName, manual, apply };
}

/**
 * Windows' own tar (bsdtar) unpacks zips; a Git or MSYS tar earlier on PATH wouldn't. Elsewhere the system tar
 * unpacks the .tar.gz.
 */
function tarCommand(platform: NodeJS.Platform): string {
  return platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed (${code}): ${stderr.trim().slice(0, 300)}`))));
  });
}

/** Starts a process that outlives this one, its output appended to `logFile`; resolves once it has started. */
function spawnDetached(cmd: string, args: string[], logFile: string, opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const fd = openSync(logFile, "a");
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: ["ignore", fd, fd], windowsHide: true, ...opts });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  }).finally(() => closeSync(fd));
}
