/**
 * Lite mode: HiveLive as one process with no database server and no Redis (blueprint §14, Phase 5).
 *   - Database: PGlite (Postgres in WebAssembly) in DATA_DIR/db, or LITE_DATABASE_URL.
 *   - Sessions, caches and realtime events: memory (sessions are also saved to DATA_DIR/sessions.json).
 *   - Background jobs: a table in the database instead of BullMQ.
 *   - The API, the worker and the built web app all run here.
 * The normal setup (separate API and worker on Postgres + Redis) is unchanged; see README → Lite mode.
 */
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildApp } from "@hivelive/api/app";
import { loadConfig } from "@hivelive/api/config";
import { createPrismaClient } from "@hivelive/db";
import { DbJobs, MemoryStore } from "@hivelive/runtime";
import { findWorkspaceRoot, loadWorkspaceEnv, resolveDataPath } from "@hivelive/shared/node";
import { startWorker } from "@hivelive/worker";

loadWorkspaceEnv();
const dataDir = resolveDataPath(process.env.DATA_DIR || "./data");
try {
  mkdirSync(dataDir, { recursive: true });
  accessSync(dataDir, constants.W_OK);
} catch {
  throw new Error(`Can't write to the data folder ${dataDir}. In Docker, set PUID/PGID to the user that owns it (\`id\` shows them).`);
}

/**
 * Lite mode keeps its own key in DATA_DIR/master.key unless HIVELIVE_MASTER_KEY is set, so a one-container
 * install needs no setup. Back it up with the data: without it, stored API keys and passwords can't be decrypted.
 */
function masterKey(): string {
  if (process.env.HIVELIVE_MASTER_KEY) return process.env.HIVELIVE_MASTER_KEY;
  const file = join(dataDir, "master.key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const key = randomBytes(32).toString("base64");
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  console.log(`Created ${file}. Back it up with your data: stored passwords and API keys need it.`);
  return key;
}

/** The built web app, if there is one (pnpm lite builds it; the Docker image includes it). */
function webRoot(): string | undefined {
  if (process.env.WEB_ROOT) return process.env.WEB_ROOT;
  const root = findWorkspaceRoot();
  const dist = root ? join(root, "apps", "web", "dist") : null;
  return dist && existsSync(join(dist, "index.html")) ? dist : undefined;
}

const env: NodeJS.ProcessEnv = {
  ...process.env,
  // Not DATABASE_URL: in a dev checkout that's the normal setup's Postgres database.
  DATABASE_URL: process.env.LITE_DATABASE_URL || `pglite:${join(dataDir, "db")}`,
  REDIS_URL: "",
  HIVELIVE_MASTER_KEY: masterKey(),
  WEB_ROOT: webRoot(),
};
const config = loadConfig(env);

const prisma = createPrismaClient(config.databaseUrl);
const kv = new MemoryStore({ persist: { file: join(dataDir, "sessions.json"), prefixes: ["hl:session:"] } });
const jobs = new DbJobs(prisma);
const app = await buildApp({ config, prisma, kv, jobs });
const worker = await startWorker({ prisma, kv, jobs, masterKey: config.masterKey, env });

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await worker.close();
  await kv.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await app.listen({ host: config.host, port: config.port });
  const where = config.databaseUrl.startsWith("pglite:") ? config.databaseUrl.slice("pglite:".length) : "LITE_DATABASE_URL";
  app.log.info(`HiveLive lite mode: database ${where}${config.webRoot ? "" : "; web app not built, API only"}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
