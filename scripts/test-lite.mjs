// Runs the API and worker integration tests against lite mode's runtime: PGlite in memory instead of Postgres,
// memory instead of Redis, and the database job queue instead of BullMQ. Needs no Docker.
//   node scripts/test-lite.mjs        (pnpm test:lite)
import { spawnSync } from "node:child_process";

const env = { ...process.env, HIVELIVE_TEST_RUNTIME: "lite", DATABASE_URL_TEST: "pglite:memory" };
const args = ["-r", "--workspace-concurrency=1", "--filter", "@hivelive/api", "--filter", "@hivelive/worker", "--filter", "@hivelive/runtime", "test"];
const r = spawnSync("pnpm", args, { stdio: "inherit", env, shell: process.platform === "win32" });
process.exit(r.status ?? 1);
