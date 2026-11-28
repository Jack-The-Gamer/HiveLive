import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ADMIN } from "../config.js";

/**
 * Automated accessibility checks (WCAG 2.2 A and AA rules that axe can test) on every main page, at desktop
 * and phone widths. Runs after the happy path (playwright.config.ts), so there's a library item, a
 * download and settings to look at. Keyboard use is covered by keyboard.spec.ts.
 */
let page: Page;

test.beforeAll(async ({ browser }) => {
  // axe needs a page from its own context.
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

async function expectNoViolations(name: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  // One readable line per problem: rule, impact, and the first few elements it found.
  const found = violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help}\n` +
      v.nodes
        .slice(0, 4)
        // axe's summary has the details, e.g. the colours and ratio for contrast.
        .map((n) => `    ${n.target.join(" ")}  ${(n.failureSummary ?? "").split("\n").slice(1).join(" ").trim().slice(0, 160)}`)
        .join("\n"),
  );
  expect(found, `Accessibility problems on ${name}`).toEqual([]);
}

async function openItem(p: Page) {
  await p.goto("/library");
  await p.getByText("Sintel", { exact: true }).filter({ visible: true }).first().click();
  await expect(p.getByRole("heading", { name: "Sintel", level: 1 })).toBeVisible();
}

/** Each page, and what shows it's finished loading. */
const PAGES: Array<{ name: string; open: (p: Page) => Promise<void> }> = [
  {
    name: "Discover",
    open: async (p) => {
      await p.goto("/discover");
      await expect(p.getByRole("heading", { level: 1 }).or(p.getByRole("region", { name: "Trending now" })).first()).toBeVisible();
    },
  },
  {
    name: "Search results",
    open: async (p) => {
      await p.goto("/search?q=night");
      await expect(p.getByText("Night of the Living Dead 1968 1080p BluRay x264").filter({ visible: true })).toBeVisible();
    },
  },
  {
    name: "Library",
    open: async (p) => {
      await p.goto("/library");
      await expect(p.getByText("Sintel", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    },
  },
  { name: "Library item", open: openItem },
  {
    name: "Player",
    open: async (p) => {
      await openItem(p);
      await p.getByRole("link", { name: /^(Resume from|Play)/ }).first().click();
      await expect(p.getByRole("button", { name: /^(Play|Pause)$/ }).first()).toBeVisible();
      await p.locator("video").evaluate((v: HTMLVideoElement) => v.pause());
    },
  },
  {
    name: "Downloads",
    open: async (p) => {
      await p.goto("/downloads");
      await expect(p.getByText("In library", { exact: true })).toBeVisible();
    },
  },
  {
    name: "Settings",
    open: async (p) => {
      await p.goto("/settings");
      await expect(p.getByRole("region", { name: "Indexers" }).getByText("Mock indexer")).toBeVisible();
    },
  },
];

for (const viewport of [
  { label: "desktop", size: { width: 1280, height: 800 } },
  { label: "phone", size: { width: 390, height: 844 } },
]) {
  for (const { name, open } of PAGES) {
    test(`${name} (${viewport.label})`, async () => {
      await page.setViewportSize(viewport.size);
      await open(page);
      await expectNoViolations(`${name} (${viewport.label})`);
    });
  }
}

test("Built-in download client settings", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/settings");
  const client = page.getByRole("region", { name: "Download client" });
  // Only looked at, not saved: the other tests use qBittorrent.
  await client.getByLabel("Client").selectOption({ label: "Built in (recommended)" });
  await expect(client.getByLabel("Download limit (KiB/s)")).toBeVisible();
  await expectNoViolations("Built-in download client settings");
});

test("Sign in page", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/discover");
  await page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectNoViolations("Sign in");
});
