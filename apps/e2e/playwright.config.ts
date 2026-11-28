import { defineConfig, devices } from "@playwright/test";
import { E2E_URL } from "./config.js";

/**
 * End-to-end tests (blueprint §14, Phase 6): a real browser against a throwaway one-process server on PGlite (server.ts).
 *
 * The browser is an installed Edge (Windows) or Chrome (macOS, Linux): HiveLive's video is H.264, which
 * Playwright's own Chromium can't play. E2E_BROWSER picks another channel, e.g. E2E_BROWSER=msedge.
 */
const channel = process.env.E2E_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome");

export default defineConfig({
  testDir: "tests",
  // One server and one database for every test: run them in order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: E2E_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  // The happy path sets the server up (admin, settings, a movie in the library); the other suites use that.
  projects: [
    { name: "happy-path", testMatch: "happy-path.spec.ts", use: { ...devices["Desktop Chrome"], channel } },
    {
      name: "after-setup",
      testIgnore: "happy-path.spec.ts",
      dependencies: ["happy-path"],
      use: { ...devices["Desktop Chrome"], channel },
    },
  ],
  webServer: {
    command: "node --import tsx server.ts",
    url: `${E2E_URL}/api/v1/health`,
    // Building the web app and starting PGlite take a while on a slow machine.
    timeout: 180_000,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
  },
});
