import { existsSync } from "node:fs";
import { join } from "node:path";
import { findWorkspaceRoot } from "./paths.js";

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
