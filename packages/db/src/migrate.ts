import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { isPgliteUrl } from "./pglite.js";

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "prisma", "migrations");
/** The advisory lock Prisma's own migrate takes, so HiveLive and the Prisma CLI never migrate at the same time. */
const PRISMA_MIGRATE_LOCK = 72707369;

/** Migration folders, in the order they apply. */
function migrationNames(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

/**
 * Applies pending migrations before HiveLive starts. PGlite needs nothing here: createPrismaClient migrates it on
 * connect. A Postgres server gets what `prisma migrate deploy` does, without the Prisma CLI (which, with its
 * engines, is most of an installed HiveLive's size): each pending migration.sql runs in order, recorded in Prisma's
 * own `_prisma_migrations` table with the same checksum (SHA-256 of the file), so databases migrated either way
 * stay interchangeable, and `prisma migrate dev` / `status` in a checkout see them as applied.
 */
export async function migrateDatabase(databaseUrl: string): Promise<string[]> {
  if (isPgliteUrl(databaseUrl)) return [];
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query(`SELECT pg_advisory_lock(${PRISMA_MIGRATE_LOCK})`);
    // Prisma's own definition of its table.
    await client.query(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id"                  VARCHAR(36) PRIMARY KEY NOT NULL,
      "checksum"            VARCHAR(64) NOT NULL,
      "finished_at"         TIMESTAMPTZ,
      "migration_name"      VARCHAR(255) NOT NULL,
      "logs"                TEXT,
      "rolled_back_at"      TIMESTAMPTZ,
      "started_at"          TIMESTAMPTZ NOT NULL DEFAULT now(),
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    )`);
    const { rows } = await client.query<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>(
      `SELECT "migration_name", "finished_at", "rolled_back_at" FROM "_prisma_migrations"`,
    );
    const failed = rows.find((r) => !r.finished_at && !r.rolled_back_at);
    if (failed) {
      throw new Error(
        `The database migration ${failed.migration_name} failed earlier and has to be fixed by hand before HiveLive can start (see \`prisma migrate resolve\`).`,
      );
    }
    const done = new Set(rows.filter((r) => r.finished_at).map((r) => r.migration_name));

    for (const name of migrationNames().filter((n) => !done.has(n))) {
      const script = readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"));
      const id = randomUUID();
      await client.query(`INSERT INTO "_prisma_migrations" ("id", "checksum", "migration_name") VALUES ($1, $2, $3)`, [
        id,
        createHash("sha256").update(script).digest("hex"),
        name,
      ]);
      try {
        // One simple query: Postgres runs a multi-statement script as one implicit transaction, as with Prisma.
        await client.query(script.toString("utf8"));
      } catch (err) {
        await client.query(`UPDATE "_prisma_migrations" SET "logs" = $2 WHERE "id" = $1`, [id, (err as Error).message]);
        throw new Error(`Couldn't apply the database migration ${name}: ${(err as Error).message}`);
      }
      await client.query(`UPDATE "_prisma_migrations" SET "finished_at" = now(), "applied_steps_count" = 1 WHERE "id" = $1`, [id]);
      applied.push(name);
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${PRISMA_MIGRATE_LOCK})`).catch(() => {});
    await client.end().catch(() => {});
  }
  if (applied.length) console.log(`Applied ${applied.length} database migration(s): ${applied.join(", ")}`);
  return applied;
}
