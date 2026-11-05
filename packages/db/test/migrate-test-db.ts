import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadWorkspaceEnv } from "@hivelive/shared/node";

/** Brings the dedicated test database up to the latest migration before any test runs. */
export default function setup(): void {
  loadWorkspaceEnv();
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST is not set (see .env.example)");
  if (url === process.env.DATABASE_URL) throw new Error("DATABASE_URL_TEST must differ from DATABASE_URL");
  // Lite mode (pglite:memory): each test file gets a fresh database, migrated when it opens.
  if (url.startsWith("pglite:")) return;

  execSync("pnpm exec prisma migrate deploy", {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit",
  });
}
