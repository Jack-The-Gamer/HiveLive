/**
 * HiveLive's one entry point: the API, the worker and the built web app in a single process.
 *   - Database: DATABASE_URL (a Postgres server), or PGlite (Postgres in WebAssembly) in DATA_DIR/db when it's
 *     unset or with --lite. Pending migrations are applied on start either way.
 *   - Sessions, caches, events and background jobs: tables in that database (@hivelive/runtime).
 *   - Torrents: one engine (WebTorrent) for streaming and the built-in download client, shared by the API and
 *     the worker. Its downloads are saved in the database and carry on after a restart.
 *   - --role api / --role worker run the two halves as separate processes on one Postgres server, for big
 *     installs. The default, --role all, runs both. Split, the built-in download client isn't available (it
 *     needs the API and worker in one process), so use qBittorrent or Transmission.
 *   - --open opens HiveLive in the browser once it's up, or straight away if it's already running.
 *   - --background starts it as a hidden process logging to DATA_DIR/logs/hivelive.log (unless it's already
 *     running) and returns; --stop asks a running one to shut down cleanly; --wait waits (up to 2 minutes) for one
 *     something else is starting, e.g. launchd, without starting another. Shortcuts and installers use these.
 *   - --apply-update <folder> is run by a downloaded portable build to replace the HiveLive in <folder> with
 *     itself (addendum 4, apply-update.ts).
 *   - Data: DATA_DIR (./data in a checkout; the OS's usual per-user folder in a packaged build), holding the
 *     database, master.key, media/, downloads/, cache/ and plugins/ unless those are set on their own, and an
 *     optional settings.env with any of the settings an .env file takes.
 *
 * Only light modules are imported up front: --stop, --background and "already running" answer before the
 * server's own modules load, so a shortcut's window is gone in a moment.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { findWorkspaceRoot, loadWorkspaceEnv, resolveDataPath } from "@hivelive/shared/node";
import { backgroundLog, controlPath, isListening, listenForStop, requestStop, startDetached } from "./control.js";
import { shouldShowTray, startTray, type Tray } from "./tray.js";
import { backupDatabaseBeforeUpgrade } from "./backup.js";
import { createUpdater, detectInstall } from "./updater.js";
import {
  applyDefaults,
  browserUrl,
  dataFolderDefaults,
  defaultDataDir,
  healthUrl,
  isRunning,
  openBrowser,
  packagedDefaults,
  packagedHome,
} from "./packaged.js";

/**
 * The environment HiveLive was started with, before .env, settings.env and the packaged defaults (which include
 * the version) are added. What an update starts gets this, so the new version reads its own defaults.
 */
const launchEnv: NodeJS.ProcessEnv = { ...process.env };

const { values: args } = parseArgs({
  options: {
    role: { type: "string", default: "all" },
    /** PGlite in DATA_DIR/db even if DATABASE_URL is set (in a dev checkout, .env points at the dev Postgres). */
    lite: { type: "boolean", default: false },
    open: { type: "boolean", default: false },
    background: { type: "boolean", default: false },
    stop: { type: "boolean", default: false },
    wait: { type: "boolean", default: false },
    "apply-update": { type: "string" },
  },
});
const role = args.role as "all" | "api" | "worker";
if (!["all", "api", "worker"].includes(role)) throw new Error(`--role must be all, api or worker (got ${args.role}).`);

/** A packaged build's folder (scripts/package.mjs), with node, app/, web/ and ffmpeg/. */
const home = packagedHome();
// A checkout's .env is for development; a packaged build uses settings.env (below), even when it sits inside one.
if (!home) loadWorkspaceEnv();
const dataDir = resolveDataPath(process.env.DATA_DIR || (home ? defaultDataDir() : "./data"));
try {
  mkdirSync(dataDir, { recursive: true });
  accessSync(dataDir, constants.W_OK);
} catch {
  throw new Error(`Can't write to the data folder ${dataDir}. In Docker, set PUID/PGID to the user that owns it (\`id\` shows them).`);
}
// An installed HiveLive has no .env: its settings go in DATA_DIR/settings.env. Like .env, it never overrides
// what's already set, and it comes before the defaults below so it can change them.
const settingsFile = join(dataDir, "settings.env");
if (existsSync(settingsFile)) process.loadEnvFile(settingsFile);
if (home) applyDefaults(process.env, packagedDefaults(home));
applyDefaults(process.env, dataFolderDefaults(dataDir));

if (args.stop) {
  const result = await requestStop(controlPath(dataDir));
  console.log(result === "stopped" ? "HiveLive stopped." : "HiveLive isn't running.");
  process.exit(0);
}

// Where it listens: the same defaults as the API's config (API_HOST, API_PORT), read before that loads.
const host = process.env.API_HOST || "127.0.0.1";
const port = Number(process.env.API_PORT) || 3000;
const url = browserUrl(host, port);
if (args["apply-update"]) {
  const { applyUpdate, ownBuildFolder } = await import("./apply-update.js");
  const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
  try {
    const result = await applyUpdate({
      source: ownBuildFolder(),
      target: args["apply-update"],
      control: controlPath(dataDir),
      health: healthUrl(host, port),
      log,
      env: launchEnv,
    });
    process.exit(result === "updated" ? 0 : 1);
  } catch (err) {
    log(`Update failed: ${(err as Error).stack ?? err}`);
    process.exit(1);
  }
}
if (args.wait) {
  const end = Date.now() + 120_000;
  while (!(await isRunning(healthUrl(host, port)))) {
    if (Date.now() > end) {
      console.error(`HiveLive didn't start within 2 minutes. Its log: ${join(dataDir, "logs", "hivelive.log")}`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (args.open) openBrowser(url);
  process.exit(0);
}
// Running already: its stop pipe answers (instant), or failing that, its address does.
const running = async () => (await isListening(controlPath(dataDir))) || (await isRunning(healthUrl(host, port)));
if ((args.open || args.background) && role !== "worker" && (await running())) {
  // Already running (e.g. started at sign-in): just show it.
  console.log(`HiveLive is already running at ${url}`);
  if (args.open) openBrowser(url);
  process.exit(0);
}
if (args.background) {
  const logFile = backgroundLog(dataDir);
  startDetached(logFile, process.argv, process.execArgv, launchEnv);
  console.log(`HiveLive is starting in the background (log: ${logFile}).`);
  process.exit(0);
}

// Starting the server: now load it.
const [{ buildApp }, { loadConfig }, db, { createRuntime, LibraryFolder }, { SecretBox }, { BuiltinClient }, { EngineProcess }, { startWorker }] = await Promise.all([
  import("@hivelive/api/app"),
  import("@hivelive/api/config"),
  import("@hivelive/db"),
  import("@hivelive/runtime"),
  import("@hivelive/shared/node"),
  import("@hivelive/torrent-clients"),
  import("@hivelive/torrent-clients/engine"),
  import("@hivelive/worker"),
]);
const { createPrismaClient, isPgliteUrl, migrateDatabase, prismaTorrentStore } = db;

const databaseUrl = (!args.lite && process.env.DATABASE_URL) || `pglite:${join(dataDir, "db")}`;
if (isPgliteUrl(databaseUrl) && role !== "all") {
  throw new Error("--role api and --role worker need a Postgres server (DATABASE_URL): a PGlite database can only be opened by one process.");
}

/**
 * HiveLive keeps its own key in DATA_DIR/master.key unless HIVELIVE_MASTER_KEY is set, so an install needs no
 * setup. Back it up with the data: without it, stored API keys and passwords can't be decrypted.
 */
function masterKey(): string {
  if (process.env.HIVELIVE_MASTER_KEY) return process.env.HIVELIVE_MASTER_KEY;
  const file = join(dataDir, "master.key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  if (role !== "all") throw new Error("Set HIVELIVE_MASTER_KEY when running the API and worker separately, so both use the same key.");
  const key = randomBytes(32).toString("base64");
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  console.log(`Created ${file}. Back it up with your data: stored passwords and API keys need it.`);
  return key;
}

/** The built web app, if there is one (`pnpm start` builds it; the Docker image includes it). */
function webRoot(): string | undefined {
  if (process.env.WEB_ROOT) return process.env.WEB_ROOT;
  const root = findWorkspaceRoot();
  const dist = root ? join(root, "apps", "web", "dist") : null;
  return dist && existsSync(join(dist, "index.html")) ? dist : undefined;
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  HIVELIVE_MASTER_KEY: masterKey(),
  WEB_ROOT: role === "worker" ? undefined : webRoot(),
};
const config = loadConfig(env);

// A copy of a PGlite database before a new version migrates it (addendum 4).
const pgliteFolder = isPgliteUrl(databaseUrl) ? databaseUrl.slice("pglite:".length) : null;
const versionStarted =
  pgliteFolder && pgliteFolder !== "memory"
    ? backupDatabaseBeforeUpgrade({ dataDir, dbDir: pgliteFolder, version: config.version, log: (m) => console.log(m) })
    : () => {};
await migrateDatabase(databaseUrl);
versionStarted();
const prisma = createPrismaClient(databaseUrl);
const { kv, jobs } = createRuntime(prisma, databaseUrl);

/**
 * One torrent engine for streaming and the built-in download client, when the API and worker share this process.
 * It runs in a process of its own (EngineProcess), so it can be bound to a VPN's connection (addendum 3).
 */
let torrents: { engine: InstanceType<typeof EngineProcess>; builtin: InstanceType<typeof BuiltinClient> } | undefined;
if (role === "all") {
  const savedClient = await prisma.downloadClientConfig.findFirst({ where: { isDefault: true } });
  const engine = new EngineProcess({
    previewRoot: join(config.cacheRoot, "preview"),
    port: config.preview.port,
    discovery: config.preview.discovery,
    mapPort: savedClient?.type === "builtin" && savedClient.mapPort,
    store: prismaTorrentStore(prisma, new SecretBox(config.masterKey)),
    log: (m) => console.warn(m),
  });
  torrents = { engine, builtin: new BuiltinClient(engine) };
}

// buildApp gives the engine its saved network connection, so restore it after.
// One library folder for the API and worker (it follows Settings, and MEDIA_ROOT when that's set).
const libraryFolder = await LibraryFolder.load({
  prisma,
  kv,
  defaultPath: config.mediaRoot,
  lockedBy: config.mediaRootLocked ? "MEDIA_ROOT" : null,
});
const app: Awaited<ReturnType<typeof buildApp>> | null =
  role === "worker"
    ? null
    : await buildApp({
        config,
        prisma,
        kv,
        jobs,
        torrents,
        libraryFolder,
        // Updating restarts the whole process, so only a HiveLive running everything updates itself.
        updateInstaller: role === "all" ? createUpdater({ install: detectInstall(home), dataDir, env: launchEnv, log: (m) => console.log(m) }) : undefined,
      });
if (torrents) {
  const restored = await torrents.engine.restore();
  if (restored) console.log(`Built-in download client: ${restored} torrent(s) restored`);
}
const worker =
  role === "api" ? null : await startWorker({ prisma, kv, jobs, masterKey: config.masterKey, env, builtin: torrents?.builtin ?? null, libraryFolder });
// The worker's timers don't hold the process open on their own.
const keepAlive = role === "worker" ? setInterval(() => {}, 1 << 30) : null;

const log = (m: string) => (app ? app.log.info(m) : console.log(m));
let control: Server | null = null;
let tray: Tray | null = null;
let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log(`${signal} received, shutting down`);
  tray?.close();
  tray = null;
  if (keepAlive) clearInterval(keepAlive);
  await app?.close();
  await worker?.close();
  // Last of the torrent users gone: save every download's progress and stop.
  await torrents?.engine.close();
  await libraryFolder.close();
  await jobs.close();
  await kv.close();
  await prisma.$disconnect();
  // Last: whoever asked to stop waits until the pipe goes away.
  await new Promise<void>((resolve) => (control ? control.close(() => resolve()) : resolve()));
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

const where = isPgliteUrl(databaseUrl) ? `PGlite in ${databaseUrl.slice("pglite:".length)}` : "Postgres (DATABASE_URL)";
if (app) {
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}
log(`HiveLive (${role === "all" ? "API, worker and web" : role}): database ${where}${app && !config.webRoot ? "; web app not built, API only" : ""}`);
if (app) log(`Open ${url} in a browser. Data folder: ${dataDir}`);
// One HiveLive per data folder can be stopped with --stop (installers and the "Stop HiveLive" shortcut use it).
if (role === "all") {
  control = await listenForStop(controlPath(dataDir), () => void shutdown("Stop request"));
  if (!control) log("Another HiveLive is using this data folder; --stop will reach that one, not this.");
}
if (app && role === "all") {
  tray = startTray({ url, show: shouldShowTray({ packaged: home !== null }), onStop: () => void shutdown("Tray"), log });
}
if (args.open && app) openBrowser(url);
