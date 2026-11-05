#!/usr/bin/env node
// Runs the test suite (or another pnpm command) in a Linux container with FFmpeg, against the dev
// Postgres/Redis containers. Usage: pnpm test:linux [pnpm args...]   (default: test)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const image = "hivelive-test-env:local";
const args = process.argv.slice(2);

const env = Object.fromEntries(
  readFileSync(join(root, ".env"), "utf8")
    .split(/\r?\n/)
    .map((l) => l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^["']|["']$/g, "")]),
);
// Inside the container, the dev databases are reached by their Compose service names.
const inDocker = (url) => url?.replace(/@(localhost|127\.0\.0\.1)(?=[:/])/, "@postgres");
const vars = {
  DATABASE_URL: inDocker(env.DATABASE_URL),
  DATABASE_URL_TEST: inDocker(env.DATABASE_URL_TEST),
  REDIS_URL: "redis://redis:6379",
  HIVELIVE_MASTER_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", // throwaway, tests only
  CHECKPOINT_DISABLE: "1",
};
if (!vars.DATABASE_URL_TEST) {
  console.error("DATABASE_URL_TEST is missing from .env (run `pnpm env:init`).");
  process.exit(1);
}

const docker = (a) => spawnSync("docker", a, { stdio: "inherit", cwd: root });
// The Dockerfile goes in on stdin: no build context to upload.
let r = spawnSync("docker", ["build", "-q", "-t", image, "-"], {
  input: readFileSync(join(root, "docker", "Dockerfile.test")),
  stdio: ["pipe", "inherit", "inherit"],
});
if (r.status !== 0) process.exit(r.status ?? 1);
r = docker([
  "run", "--rm", "--network", "hivelive-dev_default",
  "-v", `${root}:/src:ro`,
  ...Object.entries(vars).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
  image, "sh", "/src/scripts/linux-test.sh", ...(args.length ? args : ["test"]),
]);
process.exit(r.status ?? 1);
