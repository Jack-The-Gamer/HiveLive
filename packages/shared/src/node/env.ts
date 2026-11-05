import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Loads the monorepo root .env (found by walking up to pnpm-workspace.yaml).
 * Variables already set in the environment win, so Docker/CI config is never overridden.
 */
export function loadWorkspaceEnv(startDir: string = process.cwd()): void {
  let dir = startDir;
  for (;;) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) {
      const file = join(dir, ".env");
      if (existsSync(file)) process.loadEnvFile(file);
      return;
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}
