import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADMIN } from "../config.js";

/**
 * Using HiveLive with the keyboard only (blueprint §14, Phase 6): skipping to the content, where focus goes
 * after moving to another page, the player's controls and shortcuts, and dialogs (focus moves in, Escape
 * closes, focus comes back). Runs after the happy path, so there's a movie to play.
 */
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

const focused = (p: Page) => p.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return { tag: el?.tagName.toLowerCase(), id: el?.id, label: el?.getAttribute("aria-label") ?? el?.textContent?.trim() };
});

async function expectNoViolationsIn(selector: string) {
  const { violations } = await new AxeBuilder({ page }).include(selector).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("the first Tab offers a skip link to the page's content", async () => {
  await page.goto("/library");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Skip to content" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport(); // visible once focused
  await page.keyboard.press("Enter");
  expect(await focused(page)).toMatchObject({ tag: "main", id: "main" });
});

test("moving to another page puts focus on its content and names it in the title", async () => {
  await page.goto("/library");
  const downloads = page.getByRole("navigation", { name: "Main" }).first().getByRole("link", { name: "Downloads" });
  await downloads.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Downloads", level: 1 })).toBeVisible();
  expect(await focused(page)).toMatchObject({ tag: "main" });
  await expect(page).toHaveTitle("Downloads · HiveLive");
});

test.describe("the player", () => {
  let video: Locator;
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  const muted = () => video.evaluate((v: HTMLVideoElement) => v.muted);

  test.beforeAll(async () => {
    await page.goto("/library");
    await page.getByText("Sintel", { exact: true }).filter({ visible: true }).first().click();
    await page.getByRole("link", { name: "Play from start" }).or(page.getByRole("link", { name: "Play", exact: true })).first().click();
    video = page.locator("video");
    await expect(video).toBeVisible();
    await expect(page).toHaveTitle(/^Sintel \(2010\) · HiveLive$/);
    await video.evaluate((v: HTMLVideoElement) => {
      v.pause();
      v.currentTime = 5;
    });
  });

  test("shortcuts: K plays and pauses, arrows skip, M mutes", async () => {
    await page.getByLabel("Video player").focus();
    await page.keyboard.press("k");
    await expect.poll(paused).toBe(false);
    await page.keyboard.press("k");
    await expect.poll(paused).toBe(true);

    const before = await time();
    await page.keyboard.press("ArrowRight");
    await expect.poll(time).toBeGreaterThanOrEqual(before + 9);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(time).toBeLessThan(before + 2);

    const wasMuted = await muted();
    await page.keyboard.press("m");
    await expect.poll(muted).toBe(!wasMuted);
    await page.keyboard.press("m");
  });

  test("Space on a focused button presses that button, not play", async () => {
    const mute = page.getByRole("button", { name: /^(Mute|Unmute)$/ });
    await mute.focus();
    const wasMuted = await muted();
    await page.keyboard.press("Space");
    await expect.poll(muted).toBe(!wasMuted);
    expect(await paused()).toBe(true);
    await page.keyboard.press("Space");
  });

  test("the seek bar skips 10 seconds with the arrow keys", async () => {
    const seek = page.getByRole("slider", { name: "Seek" });
    await seek.focus();
    const before = await time();
    await page.keyboard.press("ArrowRight");
    await expect.poll(time).toBeGreaterThanOrEqual(before + 9);
    await expect(seek).toHaveAttribute("aria-valuetext", /^\d+:\d\d of \d+:\d\d$/);
  });

  test("the controls come back when you Tab to them while it plays", async () => {
    const back = page.getByRole("button", { name: "Back 10 seconds" });
    const opacity = () => back.evaluate((el) => getComputedStyle(el.closest(".transition-opacity")!).opacity);
    await page.getByLabel("Video player").focus();
    await page.keyboard.press("k");
    await expect.poll(paused).toBe(false);
    // They hide after 2.5 s without input while playing.
    await expect.poll(opacity, { timeout: 8_000 }).toBe("0");
    await back.focus(); // what Tab would land on; the wrapper sees focus arrive
    await expect.poll(opacity).toBe("1");
    await page.keyboard.press("k");
    await expect.poll(paused).toBe(true);
  });
});

test("Fix match dialog: focus moves in, Escape closes it, focus returns", async () => {
  await page.goto("/library");
  await page.getByText("Sintel", { exact: true }).filter({ visible: true }).first().click();
  const trigger = page.getByRole("button", { name: "Fix match" });
  await trigger.focus();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await expectNoViolationsIn("dialog[open]");

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("notifications panel: opens from the keyboard, Escape closes it, focus returns", async () => {
  await page.goto("/discover");
  const bell = page.getByRole("button", { name: /^Notifications/ }).filter({ visible: true });
  await bell.focus();
  await page.keyboard.press("Enter");
  await expect(bell).toHaveAttribute("aria-expanded", "true");
  const panel = page.getByRole("dialog", { name: "Notifications" });
  await expect(panel).toBeVisible();
  await expectNoViolationsIn('[role="dialog"]');

  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(bell).toBeFocused();
});

test("Discover: a title's details open from the keyboard and close with Escape", async () => {
  await page.goto("/discover");
  // A title card (not the row's scroll buttons) from TMDB: library titles open their page instead.
  const card = page.getByRole("region", { name: "Trending movies" }).getByRole("listitem").first().getByRole("button");
  await card.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expectNoViolationsIn("dialog[open]");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(card).toBeFocused();
});
