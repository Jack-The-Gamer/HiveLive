import { expect, test, type Page } from "@playwright/test";
import { ADMIN, MOCK_INDEXER_KEY, MOCK_QBIT_LOGIN, MOCK_TMDB_KEY, mocks } from "../config.js";
import { expectNoViolations } from "./axe.js";

/**
 * The core loop from a fresh install (blueprint §14, Phase 6; addendum 2, phase E): first-run setup (admin, library
 * folder, an indexer, TMDB) → the download client → search → download → organized into the library → watch, and
 * resume later.
 * Steps share one server and build on each other, so they run in order in one browser page.
 */
test.describe.configure({ mode: "serial" });

let page: Page;
const consoleErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  // Its own context: axe (first-run accessibility checks) needs one.
  page = await (await browser.newContext()).newPage();
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text());
  });
  page.on("pageerror", (e) => consoleErrors.push(e.message));
  // Failed requests, with their address (the console message alone doesn't say which).
  page.on("response", (r) => {
    if (r.status() >= 400) consoleErrors.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });
});
test.afterAll(async () => {
  await page.context().close();
});

test("first run: create the admin account", async () => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Welcome to HiveLive" })).toBeVisible();

  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN.password);
  await page.getByLabel("Confirm password").fill(ADMIN.password);
  // Required: HiveLive comes with no content sources.
  await page.getByRole("checkbox", { name: /responsible for the indexers/ }).check();
  await page.getByRole("button", { name: "Create admin account" }).click();
  await expect(page).toHaveURL(/\/welcome$/);
});

test("first run: library folder, an indexer, TMDB, then Search", async () => {
  const { indexerUrl } = mocks();

  // Library folder: browse the server's folders and make a new one.
  await expect(page.getByRole("heading", { name: "Where should your library go?" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "Library folder" })).toHaveAttribute("aria-current", "step");
  await page.getByRole("button", { name: "Browse…" }).click();
  await expect(page.getByRole("list", { name: /^Folders in / })).toBeVisible();
  await expectNoViolations(page, "First run: library folder (browsing)");
  await page.getByLabel("New folder here").fill("Library");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByLabel("Library folder")).toHaveValue(/[\\/]Library$/);
  // All on one drive here: downloads stay where they are and finished files are linked.
  await expect(page.getByText(/on the same drive, so finished files are linked/)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  // An indexer: the form is open while there are none.
  await expect(page.getByRole("heading", { name: "Add your indexers" })).toBeVisible();
  await expectNoViolations(page, "First run: indexers");
  await page.getByLabel("Type").selectOption({ label: "Torznab (generic)" });
  await page.getByLabel("Name").fill("Mock indexer");
  await page.getByLabel("URL").fill(indexerUrl);
  await page.getByLabel("API key").fill(MOCK_INDEXER_KEY);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("list", { name: "Indexers added" }).getByText("Mock indexer")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  // TMDB, then Search.
  await expect(page.getByRole("heading", { name: /Movie and TV details/ })).toBeVisible();
  await expectNoViolations(page, "First run: TMDB");
  await page.getByLabel("TMDB API key or read access token").fill(MOCK_TMDB_KEY);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText(/Key saved/)).toBeVisible();
  await page.getByRole("button", { name: "Finish and go to Search" }).click();
  await expect(page).toHaveURL(/\/search$/);
  await expect(page.getByText(ADMIN.username).first()).toBeVisible();

  // Done: the app doesn't send the admin back.
  await page.goto("/welcome");
  await expect(page).toHaveURL(/\/search$/);
});

test("settings: the choices from first run, and the download client", async () => {
  const { qbittorrentUrl, downloadsDir } = mocks();
  await page.goto("/settings");

  await expect(page.getByRole("region", { name: "Library folder" }).getByLabel("Library folder")).toHaveValue(/[\\/]Library$/);
  await expect(page.getByRole("region", { name: "Indexers" }).getByRole("listitem").filter({ hasText: "Mock indexer" })).toBeVisible();
  await expect(page.getByRole("region", { name: /Metadata/ }).getByText(/TMDB key saved/)).toBeVisible();

  const client = page.getByRole("region", { name: "Download client" });
  // The built-in client is the default; these tests use the mock qBittorrent.
  await expect(client.getByLabel("Client")).toHaveValue("builtin");
  await client.getByLabel("Client").selectOption({ label: "qBittorrent" });
  await client.getByLabel("qBittorrent Web UI URL").fill(qbittorrentUrl);
  await client.getByLabel("Username").fill(MOCK_QBIT_LOGIN.username);
  await client.getByLabel("Password").fill(MOCK_QBIT_LOGIN.password);
  await client.getByLabel("Save to (optional)").fill(downloadsDir);
  await client.getByRole("button", { name: "Save" }).click();
  await expect(client.getByText(/Connected to qBittorrent .* Saved\./)).toBeVisible();
});

test("search and download", async () => {
  await page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Search" }).click();
  const box = page.getByRole("searchbox", { name: "Search all indexers" }).or(page.getByLabel("Search all indexers"));
  await box.fill("Sintel");
  await box.press("Enter");

  const title = "Sintel 2010 1080p";
  // Results are laid out twice (table and phone list); one is hidden.
  await expect(page.getByText(title).filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: `Download ${title}` }).click();
  await expect(page.getByRole("link", { name: "In Downloads" })).toBeVisible();
});

test("the download finishes and lands in the library", async () => {
  await page.getByRole("link", { name: "In Downloads" }).click();
  await expect(page).toHaveURL(/\/downloads$/);
  // Progress updates arrive over the realtime socket; the fake client takes ~4 s, then it's organized.
  await expect(page.getByRole("progressbar", { name: "Sintel 2010 1080p progress" })).toBeVisible();
  await expect(page.getByText("In library", { exact: true })).toBeVisible({ timeout: 45_000 });
  await page.getByRole("link", { name: "Open in library →" }).click();

  // Matched against (mock) TMDB.
  await expect(page.getByRole("heading", { name: "Sintel", level: 1 })).toBeVisible();
  await expect(page.getByText("2010").first()).toBeVisible();
});

test("watch it, then resume where it stopped", async () => {
  await page.getByRole("link", { name: "Play", exact: true }).first().click();
  const video = page.locator("video");
  await expect(video).toBeVisible();
  // Autoplay may be blocked without a click; press play if it is.
  if (await video.evaluate((v: HTMLVideoElement) => v.paused)) {
    await page.getByRole("button", { name: "Play" }).first().click();
  }
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 20_000 }).toBeGreaterThan(3);
  // An MP4 the browser can decode plays directly, without a conversion.
  await expect(page.getByText("Direct play")).toBeVisible();

  // Skip ahead (resuming starts after 30 s), then pause, which saves the position.
  const forward = page.getByRole("button", { name: "Forward 10 seconds" });
  for (let i = 0; i < 4; i++) await forward.click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(40);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.goBack();
  await expect(page.getByRole("link", { name: /^Resume from 0:4\d/ }).first()).toBeVisible();

  // Resuming starts the player there.
  await page.getByRole("link", { name: /^Resume from/ }).first().click();
  await expect.poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(40);
});

test("signing out from the player keeps the position, and signing back in", async () => {
  // Still on the player from the last step, a little past 0:40.
  await page.locator("video").evaluate((v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 70;
  });
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Library" }).click();
  await page.getByText("Sintel", { exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole("link", { name: /^Resume from 1:1\d/ }).first()).toBeVisible();
});

test("no errors in the browser console", () => {
  expect(consoleErrors).toEqual([]);
});
