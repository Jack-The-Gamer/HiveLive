// Runs the API and worker integration tests on PGlite in memory instead of the Postgres test database, so they
// need no Docker. Everything else (sessions, events, jobs) is the same code as with Postgres.
//   node scripts/test-lite.mjs        (pnpm test:lite)
import { spawnSync } from "node:child_process";

const env = { ...process.env, HIVELIVE_TEST_RUNTIME: "lite", DATABASE_URL_TEST: "pglite:memory" };
const args = ["-r", "--workspace-concurrency=1", "--filter", "@hivelive/api", "--filter", "@hivelive/worker", "test"];
const r = spawnSync("pnpm", args, { stdio: "inherit", env, shell: process.platform === "win32" });
process.exit(r.status ?? 1);
