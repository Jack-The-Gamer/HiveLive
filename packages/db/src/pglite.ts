import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";

/**
 * Lite mode's database: PGlite (Postgres compiled to WebAssembly, running inside the Node process), so HiveLive
 * keeps one schema and one set of migrations while needing no database server. DATABASE_URL picks it:
 *   pglite:memory          a throwaway database (tests)
 *   pglite:<folder>        a database stored in that folder
 */
export const isPgliteUrl = (url: string | undefined): url is string => Boolean(url?.startsWith("pglite:"));

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "prisma", "migrations");

/**
 * Applies Prisma's migration SQL files that haven't run yet, in order, each in a transaction. Prisma's own
 * migrate command needs a database server, so lite mode keeps its own record in _hivelive_migrations.
 */
export async function migratePglite(db: PGlite): Promise<string[]> {
  await db.exec(`CREATE TABLE IF NOT EXISTS "_hivelive_migrations" ("name" TEXT PRIMARY KEY, "appliedAt" TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = new Set((await db.query<{ name: string }>(`SELECT "name" FROM "_hivelive_migrations"`)).rows.map((r) => r.name));
  const pending = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !done.has(d.name))
    .map((d) => d.name)
    .sort();
  for (const name of pending) {
    const sql = readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query(`INSERT INTO "_hivelive_migrations" ("name") VALUES ($1)`, [name]);
    });
  }
  return pending;
}

/** Opens (creating if needed) a PGlite database for a pglite: URL. */
export function openPglite(url: string): PGlite {
  const where = url.slice("pglite:".length);
  if (where === "memory" || where === "") return new PGlite();
  const dir = resolve(where);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return new PGlite(dir);
}

/**
 * Prisma's driver adapter for PGlite, connecting only once migrations are applied (so the first query can't
 * race them).
 */
export function pgliteAdapter(db: PGlite) {
  const inner = new PrismaPGlite(db);
  const ready = migratePglite(db);
  ready.catch(() => {}); // surfaced by connect()
  return {
    provider: inner.provider,
    adapterName: inner.adapterName,
    connect: async () => {
      await ready;
      const adapter = await inner.connect();
      // The adapter's own dispose() leaves PGlite open, which keeps the process alive after $disconnect().
      adapter.dispose = async () => {
        if (!db.closed) await db.close();
      };
      return adapter;
    },
    connectToShadowDb: () => inner.connectToShadowDb(),
  };
}
