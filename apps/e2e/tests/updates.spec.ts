import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { UpdateStatusView } from "@hivelive/shared";
import { ADMIN } from "../config.js";

/**
 * The update notice (addendum 2, phase D) and installing from Settings (addendum 4). The test server never asks
 * GitHub (UPDATE_CHECK=false), so the browser's request for the status is answered here, as if a newer release
 * were out.
 */
let page: Page;
let status: UpdateStatusView = {
  current: "0.1.0",
  enabled: true,
  disabledByServer: false,
  latest: { version: "9.9.9", url: "https://github.com/Jack-The-Gamer/HiveLive/releases/tag/v9.9.9", publishedAt: "2026-11-27T12:00:00Z" },
  newer: true,
  checkedAt: "2026-11-28T12:00:00Z",
  error: null,
  install: { kind: "portable", canInstall: true, manual: null, state: "idle", progress: null, version: null, error: null },
};
const installs: unknown[] = [];

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  await page.route("**/api/v1/settings/updates", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: status }) : route.continue(),
  );
  // Installing is answered here too: the test server mustn't download or restart anything.
  await page.route("**/api/v1/settings/updates/install", (route) => {
    installs.push(route.request().postDataJSON());
    status = { ...status, install: { ...status.install, state: "downloading", progress: 0.4, version: "9.9.9" } };
    return route.fulfill({ json: status });
  });
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
});
test.afterAll(async () => {
  await page.context().close();
});

test("admins see a newer version, in a notice they can dismiss and in Settings", async () => {
  await page.goto("/discover");
  const notice = page.getByRole("complementary", { name: "Update available" });
  await expect(notice).toContainText("HiveLive 9.9.9 is available (you have 0.1.0).");
  await expect(notice.getByRole("link", { name: "What's new and downloads" })).toHaveAttribute("href", status.latest!.url);

  const { violations } = await new AxeBuilder({ page })
    .include('aside[aria-label="Update available"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Updates" });
  await expect(section.getByRole("status")).toHaveText("Version 9.9.9 is available.");
  await expect(section.getByRole("switch", { name: "Check for updates" })).toBeChecked();

  await page.getByRole("button", { name: "Dismiss the notice about HiveLive 9.9.9" }).click();
  await expect(notice).toBeHidden();
  // Stays dismissed for this version.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(notice).toBeHidden();
});

test("admins can install it from Settings, and the page reloads once HiveLive is back on it", async () => {
  await page.goto("/settings");
  const section = page.getByRole("region", { name: "Updates" });
  await section.getByRole("button", { name: "Update and restart" }).click();
  await expect.poll(() => installs).toEqual([{ version: "9.9.9" }]);

  await expect(section.getByRole("progressbar", { name: "Downloading HiveLive 9.9.9" })).toHaveAttribute("aria-valuenow", "40");
  await expect(page.getByRole("status").filter({ hasText: "Downloading HiveLive 9.9.9 (40%)" })).toBeVisible();
  await expect(section.getByRole("button", { name: "Update and restart" })).toBeDisabled();
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

  // HiveLive comes back on the new version: the page reloads, and the message goes.
  status = { ...status, current: "9.9.9", newer: false, install: { ...status.install, state: "idle", progress: null, version: null } };
  await page.waitForEvent("load");
  await expect(section.getByRole("status")).toHaveText("Up to date.");
  await expect(page.getByText(/Downloading HiveLive/)).toBeHidden();
});
