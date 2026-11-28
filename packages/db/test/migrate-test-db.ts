import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { migrateDatabase } from "../src/migrate.js";

/**
 * Brings the dedicated test database up to the latest migration before any test runs. With pglite:memory
 * (`pnpm test:lite`), each test file gets a fresh database, migrated when it opens.
 */
export default async function setup(): Promise<void> {
  loadWorkspaceEnv();
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST is not set (see .env.example)");
  if (url === process.env.DATABASE_URL) throw new Error("DATABASE_URL_TEST must differ from DATABASE_URL");
  await migrateDatabase(url);
}
