import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isPgliteUrl } from "./pglite.js";

/** packages/db, where Prisma finds prisma/schema.prisma and the migrations. */
const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Applies pending migrations before HiveLive starts. A Postgres server gets Prisma's `migrate deploy` (it takes
 * a lock, so two processes starting at once are safe); PGlite needs nothing here, because createPrismaClient
 * migrates it on connect.
 */
export async function migrateDatabase(databaseUrl: string): Promise<void> {
  if (isPgliteUrl(databaseUrl)) return;
  // Prisma's own script, run with this Node: no shell or platform-specific launcher involved.
  const cli = createRequire(import.meta.url).resolve("prisma/build/index.js");
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, "migrate", "deploy"], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, DATABASE_URL: databaseUrl, CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" },
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", resolve);
  });
  if (code !== 0) throw new Error(`Couldn't apply database migrations (prisma migrate deploy exited with ${code}).`);
}
