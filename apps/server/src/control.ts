/**
 * Starting and stopping an installed HiveLive from shortcuts and installers (addendum 2, phase D):
 *   --background  starts HiveLive as its own hidden process, its output in DATA_DIR/logs/hivelive.log, and returns
 *   --stop        asks a running HiveLive to shut down cleanly (saving downloads, closing the database)
 * Stopping goes through a local pipe (a named pipe on Windows, a socket in the data folder elsewhere) only this
 * user can use: killing the process instead could leave PGlite's files half-written.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync } from "node:fs";
import { createConnection, createServer, type Server } from "node:net";
import { dirname, join } from "node:path";

/** The stop pipe for a data folder: one HiveLive per data folder. */
export function controlPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    const id = createHash("sha256").update(dataDir.toLowerCase()).digest("hex").slice(0, 16);
    return `\\\\.\\pipe\\hivelive-${id}`;
  }
  return join(dataDir, "control.sock");
}

/** Listens for "stop" on the pipe. Returns null if another HiveLive already has it. */
export async function listenForStop(path: string, onStop: () => void): Promise<Server | null> {
  if (!path.startsWith("\\\\")) {
    // A socket is a file in the data folder (a Windows named pipe isn't): the folder must exist.
    mkdirSync(dirname(path), { recursive: true });
    // A socket file left by a HiveLive that didn't shut down cleanly.
    if (existsSync(path) && !(await isListening(path))) rmSync(path, { force: true });
  }
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.once("data", (data: string) => {
      if (data.trim() !== "stop") return void socket.end();
      socket.end("stopping\n");
      onStop();
    });
  });
  return new Promise((resolve) => {
    server.once("error", () => resolve(null));
    server.listen(path, () => resolve(server));
  });
}

/**
 * Whether a HiveLive is running on this data folder: its stop pipe answers. Instant however busy the server is,
 * unlike an HTTP request.
 */
export function isListening(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/**
 * Asks the HiveLive on this pipe to stop, and waits (up to timeoutMs) until it has: the pipe goes away when its
 * shutdown finishes.
 */
export async function requestStop(path: string, timeoutMs = 60_000): Promise<"stopped" | "not-running"> {
  const answered = await new Promise<boolean>((resolve) => {
    const socket = createConnection(path);
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write("stop\n"));
    socket.once("data", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
  if (!answered) return "not-running";
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (!(await isListening(path))) return "stopped";
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("HiveLive was asked to stop but is still running.");
}

/** Biggest log file before it's set aside (as hivelive.old.log, replacing the previous one). */
const MAX_LOG_BYTES = 10 * 1024 * 1024;

/** The log file for background runs, set aside first if it's grown big. */
export function backgroundLog(dataDir: string): string {
  const dir = join(dataDir, "logs");
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "hivelive.log");
  if (existsSync(log) && statSync(log).size > MAX_LOG_BYTES) renameSync(log, join(dir, "hivelive.old.log"));
  return log;
}

/**
 * Starts this same command again as a hidden, detached process without --background, its output appended to
 * `logFile`, and returns at once (so a shortcut's window, if any, is gone in a moment). The new process does
 * what the flags say, e.g. opens the browser once it's up for --open. Pass the environment this process was
 * launched with, so the new one works out its own defaults (main.ts's launchEnv): after an update those differ.
 */
export function startDetached(
  logFile: string,
  argv: string[] = process.argv,
  execArgv: string[] = process.execArgv,
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const [, script, ...rest] = argv;
  const fd = openSync(logFile, "a");
  try {
    // Node's own flags too (in a checkout: --import tsx).
    const child = spawn(process.execPath, [...execArgv, script!, ...rest.filter((a) => a !== "--background")], {
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
      env,
    });
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
}
