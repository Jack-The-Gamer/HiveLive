import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { strToU8, zipSync } from "fflate";
import { ADMIN } from "../config.js";

/** Installing an indexer plugin from the browser (addendum 2, phase C), then removing it. */
const example = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "examples", "plugins", "torznab-search");
let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage();
  await page.goto("/login");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Main" }).first()).toBeVisible();
});
test.afterAll(async () => {
  await page.context().close();
});

test("install an indexer plugin from its .zip, use it, and remove it", async () => {
  await page.goto("/settings");
  const plugins = page.getByRole("region", { name: "Plugins" });
  // Zipped the way people zip a folder: everything inside one top-level folder.
  const zip = zipSync({
    "torznab-search/manifest.json": readFileSync(join(example, "manifest.json")),
    "torznab-search/index.js": readFileSync(join(example, "index.js")),
    "torznab-search/README.md": strToU8("Example"),
  });
  await plugins.locator('input[type="file"]').setInputFiles({ name: "torznab-search.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await expect(plugins.getByRole("status")).toHaveText("Installed Torznab search (example) 1.0.0. Switch it on below to use it.");

  await plugins.getByRole("switch", { name: "Turn on Torznab search (example)" }).click();
  await expect(plugins.getByRole("switch", { name: "Turn off Torznab search (example)" })).toBeVisible();

  // Switched on, it's offered as an indexer type.
  const indexers = page.getByRole("region", { name: "Indexers" });
  await indexers.getByRole("button", { name: "Add" }).click();
  await expect(indexers.getByLabel("Type").locator("option", { hasText: "Torznab search (example)" })).toHaveCount(1);
  await indexers.getByRole("button", { name: "Cancel" }).click();

  const { violations } = await new AxeBuilder({ page })
    .include('section[aria-labelledby="plugins-heading"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

  page.once("dialog", (d) => void d.accept());
  await plugins.getByRole("button", { name: "Remove Torznab search (example)" }).click();
  await expect(plugins.getByText("No plugins installed.")).toBeVisible();
});
