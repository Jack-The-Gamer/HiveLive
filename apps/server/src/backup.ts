/**
 * A copy of the PGlite database before a new version migrates it (addendum 4, decision 4). Migrations only go
 * forward, so this is the way back from an upgrade that goes wrong: stop HiveLive, put the copy in place of
 * DATA_DIR/db, and install the earlier version. Any upgrade counts, from inside the app or not.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The version that last started on this data folder. */
const LAST_VERSION_FILE = "last-version";
const KEEP = 2;

export interface DatabaseBackupOptions {
  dataDir: string;
  /** The PGlite folder. */
  dbDir: string;
  version: string;
  log: (message: string) => void;
}

/**
 * Copies `dbDir` to DATA_DIR/backups/db-before-<version> if this is a different version from the one that last
 * started (or none is recorded, but there is a database), keeping the newest two copies. Returns what to call
 * once the database has migrated, which records this version. A copy that fails is logged, not fatal.
 */
export function backupDatabaseBeforeUpgrade({ dataDir, dbDir, version, log }: DatabaseBackupOptions): () => void {
  const lastFile = join(dataDir, LAST_VERSION_FILE);
  const record = () => {
    try {
      writeFileSync(lastFile, `${version}\n`);
    } catch (err) {
      log(`Couldn't record the version in ${lastFile}: ${(err as Error).message}`);
    }
  };
  if (version === "unknown") return () => {};
  const last = existsSync(lastFile) ? readFileSync(lastFile, "utf8").trim() : null;
  if (last === version || !existsSync(dbDir) || readdirSync(dbDir).length === 0) return record;

  const backups = join(dataDir, "backups");
  const copy = join(backups, `db-before-${version}`);
  if (!existsSync(copy)) {
    try {
      mkdirSync(backups, { recursive: true });
      log(`HiveLive ${last ?? "(an earlier version)"} → ${version}: copying the database to ${copy} before upgrading it`);
      cpSync(dbDir, copy, { recursive: true });
    } catch (err) {
      rmSync(copy, { recursive: true, force: true });
      log(`Couldn't copy the database before upgrading it (${(err as Error).message}); carrying on without a copy`);
      return record;
    }
  }
  // The newest two.
  const old = readdirSync(backups)
    .filter((n) => n.startsWith("db-before-"))
    .map((n) => ({ path: join(backups, n), time: statSync(join(backups, n)).mtimeMs }))
    .sort((a, b) => b.time - a.time)
    .slice(KEEP);
  for (const { path } of old) rmSync(path, { recursive: true, force: true });
  return record;
}
