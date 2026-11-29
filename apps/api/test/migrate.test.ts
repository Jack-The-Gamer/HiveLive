import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDatabase } from "@hivelive/db";
import { testDatabaseUrl, testRuntimeIsLite } from "@hivelive/runtime/testing";
import { loadWorkspaceEnv } from "@hivelive/shared/node";

loadWorkspaceEnv();
const migrations = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "packages", "db", "prisma", "migrations");

/** HiveLive's own migrate (no Prisma CLI), on a throwaway database beside the test one. */
describe.skipIf(testRuntimeIsLite())("migrating a Postgres server", () => {
  const name = `hivelive_migrate_${randomBytes(4).toString("hex")}`;
  let admin: pg.Client;
  let url: string;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: testDatabaseUrl() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const u = new URL(testDatabaseUrl());
    u.pathname = `/${name}`;
    url = u.toString();
  });
  afterAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  });

  const query = async <T extends pg.QueryResultRow>(sql: string) => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      return (await c.query<T>(sql)).rows;
    } finally {
      await c.end();
    }
  };

  it("applies every migration once, recorded the way Prisma records them", async () => {
    const all = readdirSync(migrations, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    expect(await migrateDatabase(url)).toEqual(all);
    expect(await migrateDatabase(url)).toEqual([]);

    const rows = await query<{ migration_name: string; checksum: string; finished_at: Date | null; applied_steps_count: number }>(
      `SELECT migration_name, checksum, finished_at, applied_steps_count FROM "_prisma_migrations" ORDER BY migration_name`,
    );
    expect(rows.map((r) => r.migration_name)).toEqual(all);
    for (const r of rows) {
      // Prisma's checksum: SHA-256 of the file, so `prisma migrate status` sees these as unchanged.
      expect(r.checksum).toBe(createHash("sha256").update(readFileSync(join(migrations, r.migration_name, "migration.sql"))).digest("hex"));
      expect(r.finished_at).not.toBeNull();
      expect(r.applied_steps_count).toBe(1);
    }
    expect(await query(`SELECT 1 FROM "KvEntry" LIMIT 1`)).toEqual([]);
  });

  it("won't start over a migration that failed earlier", async () => {
    await query(`INSERT INTO "_prisma_migrations" (id, checksum, migration_name) VALUES ('x', 'x', '99999999999999_broken')`);
    await expect(migrateDatabase(url)).rejects.toThrow(/99999999999999_broken failed earlier/);
  });
});
