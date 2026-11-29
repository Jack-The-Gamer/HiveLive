#!/usr/bin/env node
// Checks a packaged build (scripts/package.mjs) the way an install runs it: starts it in the background with its
// own Node and a throwaway data folder, waits for it to answer, checks the web app and FFmpeg, and stops it with
// --stop. CI runs this on every package (.github/workflows/release.yml).
//   node scripts/smoke-package.mjs [<packaged build folder>]
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const osName = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
const home = resolve(process.argv[2] ?? join(root, "dist", `hivelive-${version}-${osName}-${process.arch}`));
const node = join(home, process.platform === "win32" ? "node.exe" : "node");
const main = join(home, "app", "src", "main.js");
const data = mkdtempSync(join(tmpdir(), "hl-smoke-"));
const port = 8099;
const base = `http://127.0.0.1:${port}`;
// What an install has: no settings, the package's own defaults. Only the data folder and port are the test's.
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: process.env.HOME, DATA_DIR: data, API_PORT: String(port) };
const hivelive = (...args) => spawnSync(node, [main, ...args], { cwd: join(home, "app"), env, encoding: "utf8" });

let failed = false;
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed = true;
};
const up = () => fetch(`${base}/api/v1/health`).then((r) => r.ok, () => false);

try {
  check(existsSync(node) && existsSync(main), `packaged build at ${home}`);
  const started = hivelive("--background");
  check(started.status === 0, "starts in the background");
  let running = false;
  for (let i = 0; i < 120 && !running; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    running = await up();
  }
  check(running, "answers on /api/v1/health");
  const page = await fetch(`${base}/setup`).then((r) => r.text(), () => "");
  check(page.includes('<div id="root">'), "serves the web app");
  const status = await fetch(`${base}/api/v1/auth/status`).then((r) => r.json(), () => null);
  check(status?.setupRequired === true, "a fresh install asks for first-run setup");
  check(/already running/.test(hivelive("--background").stdout), "a second start sees it running");
  const exe = process.platform === "win32" ? ".exe" : "";
  const ffmpeg = join(home, "ffmpeg", "bin", `ffmpeg${exe}`);
  if (existsSync(ffmpeg)) {
    const v = spawnSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8" });
    check(v.status === 0 && /libx264/.test(v.stdout), "bundled FFmpeg runs and has x264");
  } else {
    console.log("--   no bundled FFmpeg");
  }
  const stopped = hivelive("--stop");
  check(/stopped/.test(stopped.stdout) && !(await up()), "--stop shuts it down");
  const log = readFileSync(join(data, "logs", "hivelive.log"), "utf8");
  check(/Stop request received/.test(log), "it shut down cleanly (log)");
  if (failed) console.log(`\nLog:\n${log.slice(-4000)}`);
} finally {
  if (await up()) hivelive("--stop");
  rmSync(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
