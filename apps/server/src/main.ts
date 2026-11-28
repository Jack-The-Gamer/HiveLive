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
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { buildApp } from "@hivelive/api/app";
import { loadConfig } from "@hivelive/api/config";
import { createPrismaClient, isPgliteUrl, migrateDatabase, prismaTorrentStore } from "@hivelive/db";
import { createRuntime } from "@hivelive/runtime";
import { findWorkspaceRoot, loadWorkspaceEnv, resolveDataPath, SecretBox } from "@hivelive/shared/node";
import { BuiltinClient } from "@hivelive/torrent-clients";
import { TorrentEngine } from "@hivelive/torrent-clients/engine";
import { startWorker } from "@hivelive/worker";

const { values: args } = parseArgs({
  options: {
    role: { type: "string", default: "all" },
    /** PGlite in DATA_DIR/db even if DATABASE_URL is set (in a dev checkout, .env points at the dev Postgres). */
    lite: { type: "boolean", default: false },
  },
});
const role = args.role as "all" | "api" | "worker";
if (!["all", "api", "worker"].includes(role)) throw new Error(`--role must be all, api or worker (got ${args.role}).`);

loadWorkspaceEnv();
const dataDir = resolveDataPath(process.env.DATA_DIR || "./data");
try {
  mkdirSync(dataDir, { recursive: true });
  accessSync(dataDir, constants.W_OK);
} catch {
  throw new Error(`Can't write to the data folder ${dataDir}. In Docker, set PUID/PGID to the user that owns it (\`id\` shows them).`);
}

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

await migrateDatabase(databaseUrl);
const prisma = createPrismaClient(databaseUrl);
const { kv, jobs } = createRuntime(prisma, databaseUrl);

/** One torrent engine for streaming and the built-in download client, when the API and worker share this process. */
let torrents: { engine: TorrentEngine; builtin: BuiltinClient } | undefined;
if (role === "all") {
  const engine = new TorrentEngine({
    previewRoot: join(config.cacheRoot, "preview"),
    port: config.preview.port,
    discovery: config.preview.discovery,
    store: prismaTorrentStore(prisma, new SecretBox(config.masterKey)),
    log: (m) => console.warn(m),
  });
  torrents = { engine, builtin: new BuiltinClient(engine) };
  const restored = await engine.restore();
  if (restored) console.log(`Built-in download client: ${restored} torrent(s) restored`);
}

const app: Awaited<ReturnType<typeof buildApp>> | null = role === "worker" ? null : await buildApp({ config, prisma, kv, jobs, torrents });
const worker =
  role === "api" ? null : await startWorker({ prisma, kv, jobs, masterKey: config.masterKey, env, builtin: torrents?.builtin ?? null });
// The worker's timers don't hold the process open on their own.
const keepAlive = role === "worker" ? setInterval(() => {}, 1 << 30) : null;

const log = (m: string) => (app ? app.log.info(m) : console.log(m));
let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  log(`${signal} received, shutting down`);
  if (keepAlive) clearInterval(keepAlive);
  await app?.close();
  await worker?.close();
  // Last of the torrent users gone: save every download's progress and stop.
  await torrents?.engine.close();
  await jobs.close();
  await kv.close();
  await prisma.$disconnect();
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
