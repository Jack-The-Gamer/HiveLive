/**
 * A throwaway HiveLive for the end-to-end tests: the one-process server on PGlite in memory, serving a
 * fresh build of the web app, pointed at the fake indexer, download client and metadata providers in
 * scripts/. Nothing outside apps/e2e/.tmp is touched, and nothing reaches the internet.
 *
 * Playwright starts it (playwright.config.ts → webServer). To poke at it by hand: pnpm --filter @hivelive/e2e serve
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ffmpegPaths, ffmpegStatus } from "@hivelive/media";
import { loadWorkspaceEnv } from "@hivelive/shared/node";
import { startMockIndexer } from "../../scripts/mock-indexer.mjs";
import { startMockMetadata } from "../../scripts/mock-metadata.mjs";
import { startMockQbittorrent } from "../../scripts/mock-qbittorrent.mjs";
import { E2E_PORT, MOCK_QBIT_LOGIN, mocksFile } from "./config.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const tmp = join(here, ".tmp");
loadWorkspaceEnv(); // FFMPEG_PATH, if it's set there

// A fresh folder every run.
rmSync(tmp, { recursive: true, force: true });
const dirs = Object.fromEntries(
  ["media", "downloads", "cache", "data", "plugins"].map((d) => {
    const path = join(tmp, d);
    mkdirSync(path, { recursive: true });
    return [d, path];
  }),
);

// A short H.264/AAC MP4 that every browser plays directly: what the fake download client "downloads".
const status = await ffmpegStatus();
if (!status.available) throw new Error(`The end-to-end tests need FFmpeg to make a sample video: ${status.problem}`);
const sample = join(tmp, "sample.mp4");
const made = spawnSync(ffmpegPaths().ffmpeg, [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=120",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=120",
  "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
  sample,
]);
if (made.status !== 0) throw new Error(`FFmpeg couldn't make the sample video: ${made.stderr}`);

// The app as people get it: a production build of the web app.
if (!process.env.E2E_SKIP_BUILD) {
  // One command string: the shell finds pnpm(.cmd) on every platform.
  const build = spawnSync("pnpm --filter @hivelive/web build", { cwd: root, shell: true, encoding: "utf8" });
  if (build.status !== 0) throw new Error(`Building the web app failed:\n${build.stdout}${build.stderr}`);
}

const indexer = await startMockIndexer({ seeded: false });
const metadata = await startMockMetadata();
const qbit = await startMockQbittorrent({ ...MOCK_QBIT_LOGIN, durationMs: 4_000, sampleFile: sample });
// The tests read the mock addresses from here (Playwright runs them in another process).
const mocks = { indexerUrl: indexer.url, qbittorrentUrl: qbit.url, downloadsDir: dirs.downloads! };
mkdirSync(dirname(mocksFile), { recursive: true });
writeFileSync(mocksFile, JSON.stringify(mocks, null, 2));

const app = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
  cwd: join(root, "apps", "server"),
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    API_HOST: "127.0.0.1",
    API_PORT: String(E2E_PORT),
    // Set here so the server never picks up the dev Postgres from .env.
    DATABASE_URL: "pglite:memory",
    DATA_DIR: dirs.data,
    // Not MEDIA_ROOT (which fixes the folder): first run chooses the library folder.
    MEDIA_ROOT: "",
    HIVELIVE_DEFAULT_MEDIA_ROOT: dirs.media,
    CACHE_ROOT: dirs.cache,
    DOWNLOADS_ROOT: dirs.downloads,
    PLUGINS_DIR: dirs.plugins,
    WEB_ROOT: join(root, "apps", "web", "dist"),
    HIVELIVE_MASTER_KEY: "ZTJlLXRlc3RzLW9ubHktbm90LWEtcmVhbC1rZXktISE=", // 32 bytes, for this throwaway server only
    SESSION_COOKIE_SECURE: "false",
    HIVELIVE_PUBLIC_URL: "",
    HW_ACCEL: "none",
    // Nothing reaches the internet: no update checks.
    UPDATE_CHECK: "false",
    TMDB_API_URL: metadata.tmdbApi,
    TMDB_IMAGE_URL: metadata.tmdbImages,
    ANILIST_API_URL: metadata.anilistApi,
    OPENSUBTITLES_API_URL: metadata.openSubtitlesApi,
  },
});

let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  app.kill();
  await Promise.all([indexer.close(), metadata.close(), qbit.close()]);
  process.exit(code);
}
app.on("exit", (code) => void stop(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void stop(0));
