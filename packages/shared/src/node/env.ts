import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findWorkspaceRoot } from "./paths.js";

/**
 * This HiveLive's version: HIVELIVE_VERSION (a packaged build sets it from its marker file), or the checkout's
 * package.json (a checkout, or the Docker image, which is one).
 */
export function appVersion(env: NodeJS.ProcessEnv = process.env): string {
  if (env.HIVELIVE_VERSION) return env.HIVELIVE_VERSION;
  const root = findWorkspaceRoot();
  try {
    return root ? (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string }).version ?? "unknown" : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Loads the monorepo root .env (found by walking up to pnpm-workspace.yaml).
 * Variables already set in the environment win, so Docker/CI config is never overridden.
 */
export function loadWorkspaceEnv(startDir: string = process.cwd()): void {
  const root = findWorkspaceRoot(startDir);
  if (!root) return;
  const file = join(root, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}
